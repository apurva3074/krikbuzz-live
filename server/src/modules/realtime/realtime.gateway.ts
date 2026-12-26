/**
 * WebSocket gateway for live matches: `/ws?matchId=<id>[&since=<seq>]`.
 * See docs/realtime.md for the client-facing protocol.
 *
 * Public: no token is required. Per connection:
 *   1. HTTP upgrade: the per-address upgrade rate, path, query, Origin, live
 *      availability and connection limits (per instance, then per client
 *      address) are checked BEFORE upgrading (plain HTTP 4xx/5xx otherwise).
 *      A request without an Origin header (a non-browser client) passes the
 *      Origin check; one with an Origin must be in `allowedOrigins`, or be a
 *      localhost origin when `allowLocalhostOrigins` (never in production).
 *   2. On upgrade the connection subscribes to the MatchFeed at once, from
 *      the query alone (`since` absent: snapshot; `since=S`: replay). The
 *      feed alone decides what is sent and in which order
 *      (`ready`/`resumed`/`ball`); the gateway is only the SubscriberSink
 *      transport adapter and adds no queue.
 *   3. Optionally, the client may send ONE `{"type":"auth","token":"<JWT>"}`
 *      message, at any time. It is verified with the shared
 *      authenticateAccessTokenWithExpiry(); a valid token of ANY role is
 *      accepted (the connection then counts against maxConnectionsPerUser
 *      and closes with 4401 when the token expires); an invalid one closes
 *      with 4401. Delivery never depends on it. Any other client message
 *      closes with 4400.
 *   4. It closes on a missed heartbeat pong, on transport backpressure, or
 *      when the feed ends the subscription.
 */
import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { type RawData, WebSocket, WebSocketServer } from "ws";
import { z } from "zod";
import { AppError } from "../../errors/AppError.js";
import { authenticateAccessTokenWithExpiry } from "../../lib/authenticateAccessToken.js";
import { isPoolExhaustedError } from "../../lib/prismaErrors.js";
import type { AuthUser } from "../auth/auth.types.js";
import { INT4_MAX } from "../simulator/simulator.innings.js";
import { addressKey, clientAddress, MAX_TRUSTED_PROXY_HOPS } from "./realtime.client-address.js";
import type { FeedManager, SubscriberCloseReason, SubscriberSink, Subscription } from "./realtime.feed.js";
import { type ConnectionLease, type ConnectionLimiter, createConnectionLimiter } from "./realtime.limits.js";

export const WS_PATH = "/ws";
export const MAX_MATCH_ID_LENGTH = 64;
export const MAX_INCOMING_MESSAGE_BYTES = 4_096;
/** Retry-After (seconds) on an upgrade refused because database admission is saturated. */
export const OVERLOAD_RETRY_AFTER_SECONDS = 5;

/** WebSocket close codes the server sends (docs/realtime.md). */
export const CLOSE_CODES = {
  /** Server shutting down. */
  GOING_AWAY: 1001,
  /** Server-side failure (database unavailable, send failed, internal error). */
  INTERNAL_ERROR: 1011,
  /** Client too slow (backpressure), or the server is busy (reads waiting, pool exhausted); reconnect with since = last seq applied. */
  TRY_AGAIN_LATER: 1013,
  /** Malformed, binary, unexpected or repeated client message. */
  BAD_MESSAGE: 4400,
  /** An optional token was invalid or expired, or expired during the connection. */
  UNAUTHENTICATED: 4401,
  /** The match does not exist. */
  MATCH_NOT_FOUND: 4404,
  /** An optional token's verification did not finish within the timeout. */
  AUTH_TIMEOUT: 4408,
  /** `since` is ahead of the match's persisted history. */
  INVALID_CURSOR: 4409,
  /** The user already has the maximum number of connections (on this server). */
  TOO_MANY_CONNECTIONS: 4429,
} as const;

/** How each feed-initiated close is reported to the client. */
const FEED_CLOSE: Record<SubscriberCloseReason, { code: number; reason: string }> = {
  match_not_found: { code: CLOSE_CODES.MATCH_NOT_FOUND, reason: "match not found" },
  invalid_cursor: { code: CLOSE_CODES.INVALID_CURSOR, reason: "since is ahead of the match history" },
  slow_consumer: { code: CLOSE_CODES.TRY_AGAIN_LATER, reason: "too slow" },
  send_failed: { code: CLOSE_CODES.INTERNAL_ERROR, reason: "send failed" },
  unavailable: { code: CLOSE_CODES.INTERNAL_ERROR, reason: "temporarily unavailable" },
  replay_busy: { code: CLOSE_CODES.TRY_AGAIN_LATER, reason: "server busy" },
  overloaded: { code: CLOSE_CODES.TRY_AGAIN_LATER, reason: "server busy" },
  shutdown: { code: CLOSE_CODES.GOING_AWAY, reason: "server shutting down" },
};

export interface GatewayLimits {
  /** Open WebSocket connections (anonymous or not), including upgrades in progress. */
  maxConnections: number;
  /** Anonymous connections, i.e. without a verified token (counted within maxConnections). */
  maxUnauthenticated: number;
  /** Open connections per client address (IPv4 address or IPv6 /64), including upgrades in progress. */
  maxConnectionsPerIp: number;
  /** Anonymous connections per client address; counted until the socket is gone. */
  maxUnauthenticatedPerIp: number;
  /** Upgrade attempts per client address per minute, refused or not. */
  maxUpgradesPerIpPerMinute: number;
  /** Connections per user that sent a valid optional token; more are closed with 4429. Anonymous ones are never counted. */
  maxConnectionsPerUser: number;
  /** Time allowed to verify an optional token once its message arrived. */
  authTimeoutMs: number;
  /** Ping interval; a client that has not answered the previous ping is terminated. */
  heartbeatIntervalMs: number;
  /** Close with 1013 once socket.bufferedAmount exceeds this. */
  maxBufferedBytes: number;
  /** After sending a close frame, terminate if the close handshake has not completed. */
  closeHandshakeTimeoutMs: number;
}

export const DEFAULT_GATEWAY_LIMITS: Readonly<GatewayLimits> = Object.freeze({
  maxConnections: 1_000,
  maxUnauthenticated: 1_000,
  maxConnectionsPerIp: 500,
  maxUnauthenticatedPerIp: 500,
  maxUpgradesPerIpPerMinute: 100,
  maxConnectionsPerUser: 5,
  authTimeoutMs: 5_000,
  heartbeatIntervalMs: 30_000,
  maxBufferedBytes: 1_024 * 1_024,
  closeHandshakeTimeoutMs: 5_000,
});

export type AuthenticateFn = (token: string) => Promise<{ user: AuthUser; expiresAt: Date }>;

export interface GatewayOptions {
  /** The application's HTTP server (upgrades are handled on it). */
  server: Server;
  feeds: Pick<FeedManager, "subscribe">;
  /** True while live notifications are being received (e.g. listener.isListening). */
  isLiveAvailable: () => boolean;
  /**
   * True while the feeds' database admission is saturated (feeds.isSaturated):
   * new upgrades are then refused with 503 and Retry-After, before they cost an
   * authentication lookup. Best effort: a subscriber that still finds the
   * queue full is closed with 1013.
   */
  isOverloaded?: () => boolean;
  /**
   * Browser origins allowed to connect (exact scheme://host[:port]). A request
   * without an Origin header is always allowed. Undefined = no configured
   * origin: only localhost ones, if allowLocalhostOrigins, are accepted.
   */
  allowedOrigins?: readonly string[] | undefined;
  /** Also accept http(s) origins on localhost, 127.0.0.1 or [::1], any port. Development and tests only. */
  allowLocalhostOrigins?: boolean;
  limits?: Partial<GatewayLimits>;
  /**
   * Proxies in front of the server that append to X-Forwarded-For (0 to
   * MAX_TRUSTED_PROXY_HOPS = 10). 0, the default, ignores the header and uses the socket
   * address. Set it only when the server cannot be reached except through
   * those proxies: otherwise clients can choose the address they are counted under.
   */
  trustedProxyHops?: number;
  /** Per-address and per-user limits; by default created from `limits`. */
  limiter?: ConnectionLimiter;
  /** Defaults to the shared authenticateAccessTokenWithExpiry. */
  authenticate?: AuthenticateFn;
  /**
   * Testing seam: awaited after an upgrade passed every check and before its
   * handshake completes, so tests can hold an upgrade in flight. Unset in
   * production (the handshake then completes synchronously).
   */
  upgradeGate?: (request: IncomingMessage) => Promise<void>;
  log?: (message: string) => void;
}

export interface GatewayStats {
  connections: number;
  /** Accepted upgrades whose handshake has not completed yet. */
  pendingUpgrades: number;
  /** Connections without a verified token (anonymous), counted until closing starts. */
  unauthenticated: number;
  /** Open connections whose optional token was verified. */
  authenticated: number;
  subscribed: number;
  /** Timers owned by connections (token verification, expiry, heartbeat, close handshake). */
  timers: number;
}

export interface Gateway {
  stats(): GatewayStats;
  /** Rejects new upgrades, closes every connection with 1001 and waits for them. Idempotent. */
  close(): Promise<void>;
}

export type ParsedConnectParams = { ok: true; matchId: string; since: number | null } | { ok: false; reason: string };

/** Validates `/ws` query parameters. `token` (or anything else) is ignored. */
export function parseConnectParams(url: URL): ParsedConnectParams {
  const matchIds = url.searchParams.getAll("matchId");
  if (matchIds.length !== 1) return { ok: false, reason: "matchId is required exactly once" };
  const matchId = matchIds[0]!;
  if (matchId.length === 0 || matchId.length > MAX_MATCH_ID_LENGTH) {
    return { ok: false, reason: `matchId must be 1 to ${MAX_MATCH_ID_LENGTH} characters` };
  }
  const sinces = url.searchParams.getAll("since");
  if (sinces.length === 0) return { ok: true, matchId, since: null };
  if (sinces.length > 1) return { ok: false, reason: "since may be given once" };
  const raw = sinces[0]!;
  if (!/^(0|[1-9][0-9]*)$/.test(raw)) return { ok: false, reason: `since must be an integer from 0 to ${INT4_MAX}` };
  const since = Number(raw);
  if (!Number.isSafeInteger(since) || since > INT4_MAX) {
    return { ok: false, reason: `since must be an integer from 0 to ${INT4_MAX}` };
  }
  return { ok: true, matchId, since };
}

const authMessageSchema = z.strictObject({
  type: z.literal("auth"),
  token: z.string().min(1).max(MAX_INCOMING_MESSAGE_BYTES),
});

const STATUS_TEXT: Record<number, string> = {
  400: "Bad Request",
  403: "Forbidden",
  404: "Not Found",
  429: "Too Many Requests",
  503: "Service Unavailable",
};

const LOCALHOST_NAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** True for an exact http(s) origin on localhost, 127.0.0.1 or [::1] (any port). */
export function isLocalhostOrigin(origin: string): boolean {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  return (url.protocol === "http:" || url.protocol === "https:") && url.origin === origin && LOCALHOST_NAMES.has(url.hostname);
}

/** Answers a refused upgrade with a plain HTTP response, then closes the socket. */
function refuseUpgrade(socket: Duplex, status: number, retryAfterSeconds?: number): void {
  if (socket.destroyed) return;
  const text = STATUS_TEXT[status] ?? "Error";
  const retryAfter = retryAfterSeconds === undefined ? "" : `Retry-After: ${retryAfterSeconds}\r\n`;
  socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\n${retryAfter}Content-Type: text/plain\r\nContent-Length: ${Buffer.byteLength(text)}\r\n\r\n${text}`);
}

/** The largest setTimeout delay Node accepts (~24.8 days). */
const MAX_TIMER_MS = 2_147_483_647;

export function attachRealtimeGateway(options: GatewayOptions): Gateway {
  const limits: GatewayLimits = { ...DEFAULT_GATEWAY_LIMITS, ...options.limits };
  const authenticate = options.authenticate ?? authenticateAccessTokenWithExpiry;
  const log = (message: string) => (options.log ?? console.log)(`[ws] ${message}`);
  const allowedOrigins = new Set(options.allowedOrigins ?? []);
  const allowLocalhostOrigins = options.allowLocalhostOrigins ?? false;
  /** Browsers always send Origin; a request without one (a non-browser client) is never refused for it. */
  const originAllowed = (origin: string | undefined): boolean =>
    origin === undefined || allowedOrigins.has(origin) || (allowLocalhostOrigins && isLocalhostOrigin(origin));
  const trustedProxyHops = options.trustedProxyHops ?? 0;
  if (!Number.isInteger(trustedProxyHops) || trustedProxyHops < 0 || trustedProxyHops > MAX_TRUSTED_PROXY_HOPS) {
    throw new RangeError(`trustedProxyHops must be an integer from 0 to ${MAX_TRUSTED_PROXY_HOPS}`);
  }
  const limiter =
    options.limiter ??
    createConnectionLimiter({
      maxConnectionsPerIp: limits.maxConnectionsPerIp,
      maxUnauthenticatedPerIp: limits.maxUnauthenticatedPerIp,
      maxConnectionsPerUser: limits.maxConnectionsPerUser,
      maxUpgradesPerIpPerMinute: limits.maxUpgradesPerIpPerMinute,
    });
  let warnedForwardedFor = false;
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_INCOMING_MESSAGE_BYTES, clientTracking: false });

  const connections = new Set<Connection>();
  /** Upgrades that passed every check but whose handshake has not completed. */
  const pendingUpgrades = new Map<Duplex, Promise<void>>();
  let unauthenticated = 0;
  let timers = 0;
  let closing = false;
  let closePromise: Promise<void> | null = null;

  /** A timer counted in stats, so leaks are visible. */
  function startTimer(callback: () => void, ms: number, repeat = false): () => void {
    timers += 1;
    let active = true;
    const handle = repeat ? setInterval(callback, ms) : setTimeout(() => {
      if (active) {
        active = false;
        timers -= 1;
      }
      callback();
    }, ms);
    return () => {
      if (!active) return;
      active = false;
      timers -= 1;
      if (repeat) clearInterval(handle);
      else clearTimeout(handle);
    };
  }

  class Connection implements SubscriberSink {
    private state: "subscribed" | "closing" | "closed" = "subscribed";
    /** The optional token: none sent, being verified, or verified. */
    private auth: "anonymous" | "verifying" | "authenticated" = "anonymous";
    private subscription: Subscription | null = null;
    private alive = true;
    private stopAuthTimer: (() => void) | null = null;
    private stopExpiryTimer: (() => void) | null = null;
    private stopHeartbeat: () => void;
    private stopCloseTimer: (() => void) | null = null;
    private counted = true; // counted in `unauthenticated` (anonymous)
    private resolveClosed!: () => void;
    readonly closed = new Promise<void>((resolve) => {
      this.resolveClosed = resolve;
    });

    constructor(
      private readonly ws: WebSocket,
      matchId: string,
      since: number | null,
      /** Per-address (and, with a token, per-user) slots, released at cleanup. */
      private readonly lease: ConnectionLease,
    ) {
      unauthenticated += 1;
      ws.on("message", (data, isBinary) => this.onMessage(data, isBinary));
      ws.on("pong", () => {
        this.alive = true;
      });
      ws.on("close", () => this.cleanup());
      ws.on("error", (error) => {
        log(`connection error: ${error.name}`);
        this.cleanup();
        ws.terminate();
      });
      this.stopHeartbeat = startTimer(() => this.heartbeat(), limits.heartbeatIntervalMs, true);
      // Public: the query alone starts the snapshot or the replay.
      const subscription = options.feeds.subscribe({ matchId, since, sink: this });
      // The feed may end it synchronously (e.g. shutting down): never keep a subscription past release().
      if (this.state === "subscribed") this.subscription = subscription;
      else subscription.unsubscribe();
    }

    get isSubscribed(): boolean {
      return this.state === "subscribed";
    }

    get isAuthenticated(): boolean {
      return this.state === "subscribed" && this.auth === "authenticated";
    }

    private heartbeat(): void {
      if (!this.alive) {
        log("heartbeat missed: terminating the connection");
        this.cleanup();
        this.ws.terminate();
        return;
      }
      this.alive = false;
      try {
        this.ws.ping();
      } catch {
        // The close/error handlers clean up.
      }
    }

    private onMessage(data: RawData, isBinary: boolean): void {
      if (this.state !== "subscribed") return;
      // At most one optional auth message; clients send nothing else.
      if (this.auth !== "anonymous") return this.closeWith(CLOSE_CODES.BAD_MESSAGE, "unexpected message");
      if (isBinary) return this.closeWith(CLOSE_CODES.BAD_MESSAGE, "binary messages are not accepted");
      let json: unknown;
      try {
        json = JSON.parse(data.toString());
      } catch {
        return this.closeWith(CLOSE_CODES.BAD_MESSAGE, "malformed JSON");
      }
      const parsed = authMessageSchema.safeParse(json);
      if (!parsed.success) return this.closeWith(CLOSE_CODES.BAD_MESSAGE, "the only accepted message is an optional auth message");
      this.auth = "verifying";
      this.stopAuthTimer = startTimer(() => this.closeWith(CLOSE_CODES.AUTH_TIMEOUT, "authentication timeout"), limits.authTimeoutMs);
      void this.verifyToken(parsed.data.token);
    }

    /** Verifies an optional token. Any role is accepted; delivery is unaffected either way. */
    private async verifyToken(token: string): Promise<void> {
      let result: { user: AuthUser; expiresAt: Date };
      try {
        result = await authenticate(token);
      } catch (error) {
        if (this.state !== "subscribed") return;
        if (error instanceof AppError && error.status === 401) {
          return this.closeWith(CLOSE_CODES.UNAUTHENTICATED, "invalid or expired token");
        }
        if (isPoolExhaustedError(error)) {
          // No free database connection for the user lookup: shed, like an overloaded feed read.
          log("authentication shed: the database pool had no free connection");
          return this.closeWith(CLOSE_CODES.TRY_AGAIN_LATER, "server busy");
        }
        log(`authentication failed: ${error instanceof Error ? error.name : "unknown error"}`);
        return this.closeWith(CLOSE_CODES.INTERNAL_ERROR, "authentication unavailable");
      }
      if (this.state !== "subscribed" || this.auth !== "verifying") return; // closed meanwhile (e.g. verification timeout)
      const remainingMs = result.expiresAt.getTime() - Date.now();
      if (remainingMs <= 0) return this.closeWith(CLOSE_CODES.UNAUTHENTICATED, "token expired");
      // Checked and counted with no await since the state check above, so
      // concurrent verifications for one user cannot exceed the limit.
      if (!this.lease.acquireUser(result.user.id)) {
        return this.closeWith(CLOSE_CODES.TOO_MANY_CONNECTIONS, "too many connections");
      }

      this.stopAuthTimer?.();
      this.stopAuthTimer = null;
      this.uncount();
      this.lease.markAuthenticated();
      this.auth = "authenticated";
      this.stopExpiryTimer = startTimer(
        () => this.closeWith(CLOSE_CODES.UNAUTHENTICATED, "token expired"),
        Math.min(remainingMs, MAX_TIMER_MS),
      );
    }

    /** SubscriberSink: resolves once ws has written the frame to the socket. */
    send(data: string): Promise<void> {
      if (this.state !== "subscribed" || this.ws.readyState !== WebSocket.OPEN) {
        return Promise.reject(new Error("connection is not open"));
      }
      if (this.ws.bufferedAmount > limits.maxBufferedBytes) {
        this.closeWith(CLOSE_CODES.TRY_AGAIN_LATER, "too slow");
        return Promise.reject(new Error("backpressure"));
      }
      return new Promise<void>((resolve, reject) => {
        this.ws.send(data, (error) => {
          if (error) return reject(error);
          resolve();
        });
        if (this.ws.bufferedAmount > limits.maxBufferedBytes) this.closeWith(CLOSE_CODES.TRY_AGAIN_LATER, "too slow");
      });
    }

    /** SubscriberSink: the feed ended the subscription. */
    close(reason: SubscriberCloseReason): void {
      const { code, reason: text } = FEED_CLOSE[reason];
      this.closeWith(code, text);
    }

    /** Sends a close frame once; terminates if the handshake does not finish in time. */
    closeWith(code: number, reason: string): void {
      if (this.state === "closing" || this.state === "closed") return;
      this.state = "closing";
      this.release();
      try {
        this.ws.close(code, reason);
      } catch {
        this.ws.terminate();
      }
      this.stopCloseTimer = startTimer(() => this.ws.terminate(), limits.closeHandshakeTimeoutMs);
    }

    /** Stops timers and the subscription (idempotent); runs again fully on close. */
    private release(): void {
      this.stopAuthTimer?.();
      this.stopAuthTimer = null;
      this.stopExpiryTimer?.();
      this.stopExpiryTimer = null;
      this.uncount();
      const subscription = this.subscription;
      this.subscription = null;
      subscription?.unsubscribe();
    }

    private uncount(): void {
      if (!this.counted) return;
      this.counted = false;
      unauthenticated -= 1;
    }

    /** Runs once, on close, error or termination. */
    cleanup(): void {
      if (this.state === "closed") return;
      this.state = "closed";
      this.release();
      this.stopHeartbeat();
      this.stopCloseTimer?.();
      this.stopCloseTimer = null;
      connections.delete(this);
      this.lease.release();
      this.resolveClosed();
    }
  }

  function onUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void {
    socket.on("error", () => socket.destroy());
    if (closing) return refuseUpgrade(socket, 503);

    // Every attempt counts against its address's budget, malformed ones included.
    if (trustedProxyHops === 0 && !warnedForwardedFor && request.headers["x-forwarded-for"] !== undefined) {
      warnedForwardedFor = true;
      log("X-Forwarded-For received but WS_TRUSTED_PROXY_HOPS is 0: behind a proxy, every client shares the proxy's connection limits");
    }
    const key = addressKey(clientAddress(request, trustedProxyHops));
    const attempt = limiter.recordAttempt(key);
    if (!attempt.ok) return refuseUpgrade(socket, 429, attempt.retryAfterSeconds);

    let url: URL;
    try {
      url = new URL(request.url ?? "/", "http://localhost");
    } catch {
      return refuseUpgrade(socket, 400);
    }
    if (url.pathname !== WS_PATH) return refuseUpgrade(socket, 404);
    const params = parseConnectParams(url);
    if (!params.ok) return refuseUpgrade(socket, 400);

    if (!originAllowed(request.headers.origin)) return refuseUpgrade(socket, 403);
    if (!options.isLiveAvailable()) return refuseUpgrade(socket, 503);
    if (options.isOverloaded?.()) return refuseUpgrade(socket, 503, OVERLOAD_RETRY_AFTER_SECONDS);
    if (connections.size + pendingUpgrades.size >= limits.maxConnections) return refuseUpgrade(socket, 503);
    if (unauthenticated + pendingUpgrades.size >= limits.maxUnauthenticated) return refuseUpgrade(socket, 503);
    // Last check, so no later refusal has to give the address's slots back.
    const acquired = limiter.tryAcquire(key);
    if (!acquired.ok) return refuseUpgrade(socket, 429);
    const { lease } = acquired;

    // Reserve a slot until the handshake completes or the socket closes
    // (ws answers an invalid handshake itself and never calls back), released
    // exactly once, whichever happens first. close() destroys reserved sockets.
    // The lease goes to the Connection (handOver) or is released with the slot.
    let reserved = true;
    let socketClosed!: () => void;
    pendingUpgrades.set(socket, new Promise<void>((resolve) => (socketClosed = resolve)));
    const release = (handOver = false) => {
      if (!reserved) return;
      reserved = false;
      pendingUpgrades.delete(socket);
      socket.off("close", onSocketClose);
      if (!handOver) lease.release();
      socketClosed();
    };
    const onSocketClose = () => release();
    socket.once("close", onSocketClose);

    void completeUpgrade(request, socket, head, params, lease, release);
  }

  async function completeUpgrade(
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer,
    params: { matchId: string; since: number | null },
    lease: ConnectionLease,
    release: (handOver?: boolean) => void,
  ): Promise<void> {
    if (options.upgradeGate) {
      try {
        await options.upgradeGate(request);
      } catch {
        release();
        socket.destroy();
        return;
      }
    }
    // Shutdown began (and destroyed this socket) while the upgrade was pending.
    if (closing || socket.destroyed) {
      release();
      socket.destroy();
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      release(!closing);
      if (closing) {
        // Never leave an unmanaged socket behind once shutdown has started.
        ws.terminate();
        return;
      }
      connections.add(new Connection(ws, params.matchId, params.since, lease));
    });
  }

  options.server.on("upgrade", onUpgrade);
  if (allowedOrigins.size === 0) {
    log(
      "WS_ALLOWED_ORIGINS is not set: browser connections are accepted only from " +
        (allowLocalhostOrigins ? "localhost origins" : "no origin at all") +
        "; clients that send no Origin header are unaffected",
    );
  }

  return {
    stats() {
      let subscribed = 0;
      let authenticated = 0;
      for (const connection of connections) {
        if (connection.isSubscribed) subscribed += 1;
        if (connection.isAuthenticated) authenticated += 1;
      }
      return { connections: connections.size, pendingUpgrades: pendingUpgrades.size, unauthenticated, authenticated, subscribed, timers };
    },

    close() {
      closePromise ??= (async () => {
        // From here on no upgrade completes: new ones get 503, pending ones are
        // destroyed (their completion sees `closing` and creates no WebSocket).
        closing = true;
        const pending = [...pendingUpgrades.entries()];
        for (const [socket] of pending) socket.destroy();
        const open = [...connections];
        for (const connection of open) connection.closeWith(CLOSE_CODES.GOING_AWAY, "server shutting down");
        // Each connection terminates itself if its close handshake times out.
        await Promise.all([...open.map((connection) => connection.closed), ...pending.map(([, done]) => done)]);
        options.server.off("upgrade", onUpgrade);
        await new Promise<void>((resolve) => wss.close(() => resolve()));
      })();
      return closePromise;
    },
  };
}
