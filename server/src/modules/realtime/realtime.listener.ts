/**
 * Per-instance PostgreSQL LISTEN on the ball notification channel.
 *
 * Every application instance holds one dedicated `pg` Client (not Prisma,
 * not a pool) on DIRECT_DATABASE_URL, listening on BALL_NOTIFICATION_CHANNEL.
 * A notification only says "match X may have new deliveries up to seq N":
 * the listener validates it and reports it; it never loads or broadcasts
 * balls. PostgreSQL stays the source of truth.
 *
 * Lifecycle: connecting -> listening -> (connection lost) -> reconnecting ->
 * connecting ... and stopping -> stopped. One connection at a time.
 *
 * - Notifications sent while disconnected are lost (PostgreSQL never
 *   replays them). After every successful LISTEN, `onConnected` runs with
 *   `reconnect: true` on reconnections, so the application can reconcile
 *   every active match from the database.
 * - All callbacks run one at a time, in arrival order, on one queue; a
 *   throwing callback is logged and never affects the connection.
 * - A keepalive query detects silently dead connections.
 *
 * With `onLeaderboardNotification`, the same connection also listens on
 * LEADERBOARD_NOTIFICATION_CHANNEL (same payload shape: the ball that
 * settled predictions). Its callbacks run on the same ordered queue; they
 * must only start work (never await it), so a leaderboard can never hold
 * up the ball notifications queued behind it.
 */
import { fullJitter, type RetryRandom } from "../../lib/jitter.js";
import pg from "pg";
import { z } from "zod";
import { CHAT_NOTIFICATION_CHANNEL, type ChatMessageView } from "../chat/chat.repository.js";
import { COMMENTARY_NOTIFICATION_CHANNEL, type CommentaryView } from "../commentary/commentary.repository.js";
import { resolveDirectDatabaseUrl } from "../simulator/simulator.leadership.js";
import { chatMessageViewSchema } from "./realtime.messages.js";
import { INT4_MAX } from "../simulator/simulator.innings.js";
import {
  BALL_NOTIFICATION_CHANNEL,
  type BallNotificationPayload,
  LEADERBOARD_NOTIFICATION_CHANNEL,
} from "../simulator/simulator.repository.js";

export type BallNotification = BallNotificationPayload;

const commentaryNotificationSchema = z.strictObject({
  matchId: z.string().min(1),
  ballSeq: z.int().min(1).max(INT4_MAX),
  text: z.string().min(1).max(1_000),
});

/** The repository's payload contract: exactly {matchId, seq}, nothing else. */
export const ballNotificationSchema = z.strictObject({
  matchId: z.string().min(1),
  seq: z.int().min(1).max(INT4_MAX),
});

export type ParsedNotification = { ok: true; notification: BallNotification } | { ok: false; reason: string };

/** Parses a raw NOTIFY payload; never throws. */
export function parseBallNotification(payload: string | undefined): ParsedNotification {
  if (payload === undefined || payload === "") return { ok: false, reason: "empty payload" };
  let json: unknown;
  try {
    json = JSON.parse(payload);
  } catch {
    return { ok: false, reason: "payload is not JSON" };
  }
  const result = ballNotificationSchema.safeParse(json);
  if (!result.success) return { ok: false, reason: "payload does not match {matchId, seq}" };
  return { ok: true, notification: result.data };
}

/** Parses a `krikbuzz_commentary` payload ({matchId, ballSeq, text}); never throws. */
export function parseCommentaryNotification(payload: string | undefined): { ok: true; line: CommentaryView } | { ok: false; reason: string } {
  if (payload === undefined || payload === "") return { ok: false, reason: "empty payload" };
  let json: unknown;
  try {
    json = JSON.parse(payload);
  } catch {
    return { ok: false, reason: "payload is not JSON" };
  }
  const result = commentaryNotificationSchema.safeParse(json);
  return result.success ? { ok: true, line: result.data } : { ok: false, reason: "payload is not a commentary line" };
}

/** Parses a `krikbuzz_chat` payload (a ChatMessageView); never throws. */
export function parseChatNotification(payload: string | undefined): { ok: true; message: ChatMessageView } | { ok: false; reason: string } {
  if (payload === undefined || payload === "") return { ok: false, reason: "empty payload" };
  let json: unknown;
  try {
    json = JSON.parse(payload);
  } catch {
    return { ok: false, reason: "payload is not JSON" };
  }
  const result = chatMessageViewSchema.safeParse(json);
  return result.success ? { ok: true, message: result.data } : { ok: false, reason: "payload is not a chat message" };
}

export type ListenerState = "connecting" | "listening" | "reconnecting" | "stopping" | "stopped";

export interface ListenerTiming {
  /** First delay after a failed attempt or a lost connection; doubles per consecutive failure. */
  reconnectBaseDelayMs: number;
  /** Upper bound for the reconnect delay. */
  reconnectMaxDelayMs: number;
  /** Interval between keepalive queries while listening. */
  keepaliveIntervalMs: number;
  /** A keepalive slower than this counts as a lost connection. */
  keepaliveTimeoutMs: number;
  /** Timeout for establishing a connection. */
  connectTimeoutMs: number;
  /** How long stop() waits for an in-flight callback. */
  stopTimeoutMs: number;
}

export const DEFAULT_LISTENER_TIMING: Readonly<ListenerTiming> = Object.freeze({
  reconnectBaseDelayMs: 1_000,
  reconnectMaxDelayMs: 30_000,
  keepaliveIntervalMs: 10_000,
  keepaliveTimeoutMs: 5_000,
  connectTimeoutMs: 5_000,
  stopTimeoutMs: 5_000,
});

export interface ConnectedEvent {
  /** False for the first successful LISTEN, true after every reconnection. */
  reconnect: boolean;
}

export interface ListenerOptions {
  /** A validated direct URL (see resolveDirectDatabaseUrl). Never logged. */
  connectionString: string;
  /** A valid notification arrived. */
  onNotification: (notification: BallNotification) => void | Promise<void>;
  /**
   * A valid leaderboard notification arrived (predictions were settled by
   * ball `seq`). Optional: without it the channel is not listened to.
   */
  onLeaderboardNotification?: (notification: BallNotification) => void;
  /**
   * A committed chat message (the notification carries the whole message).
   * Optional: without it the chat channel is not listened to. Must only
   * start work, like onLeaderboardNotification.
   */
  onChatNotification?: (message: ChatMessageView) => void;
  /**
   * A stored AI commentary line (the notification carries it). Optional:
   * without it the commentary channel is not listened to. Must only start
   * work, like onLeaderboardNotification.
   */
  onCommentaryNotification?: (line: CommentaryView) => void;
  /** LISTEN is (re-)registered; on a reconnect, reconcile every active match. */
  onConnected?: (event: ConnectedEvent) => void | Promise<void>;
  log?: (message: string) => void;
  timing?: Partial<ListenerTiming>;
  /** Shown in logs and pg_stat_activity.application_name. */
  name?: string;
  /** Full jitter for reconnect delays (e.g. Math.random); without it delays are exactly the backoff cap. */
  retryRandom?: RetryRandom;
}

export interface BallNotificationListener {
  readonly state: ListenerState;
  /** True while LISTEN is registered on a live connection. */
  readonly isListening: boolean;
  /** Resolves true at the first successful LISTEN, or false if stopped before that. */
  readonly ready: Promise<boolean>;
  /** Stops listening and reconnecting; closes the client. Idempotent. */
  stop(): Promise<void>;
}

/**
 * Starts the listener from configuration, or logs a clear error and returns
 * null (without connecting) when DIRECT_DATABASE_URL is unusable. Never
 * throws, so the HTTP server keeps running either way.
 */
export function startBallNotificationListenerFromEnv(
  options: Omit<ListenerOptions, "connectionString"> & { directDatabaseUrl: string | undefined },
): BallNotificationListener | null {
  const { directDatabaseUrl, ...rest } = options;
  const resolved = resolveDirectDatabaseUrl(directDatabaseUrl);
  if (!resolved.ok) {
    (rest.log ?? console.log)(
      `[realtime-listener] ERROR: ${resolved.reason}. Live ball notifications are NOT started; the HTTP server keeps running.`,
    );
    return null;
  }
  return startBallNotificationListener({ ...rest, connectionString: resolved.url });
}

/** Error name and code only; messages can contain host names. */
function describe(error: unknown): string {
  if (!(error instanceof Error)) return "unknown error";
  const code = (error as { code?: unknown }).code;
  return `${error.name}${typeof code === "string" ? ` (${code})` : ""}`;
}

function sleep(ms: number, ...signals: AbortSignal[]): Promise<void> {
  return new Promise((resolve) => {
    if (signals.some((s) => s.aborted)) return resolve();
    const done = () => {
      clearTimeout(timer);
      for (const s of signals) s.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    for (const s of signals) s.addEventListener("abort", done, { once: true });
  });
}

function withTimeout<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${what} timed out after ${ms} ms`)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

async function settlesWithin(promise: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
  });
  const result = await Promise.race([promise.then(() => true, () => true), timeout]);
  clearTimeout(timer);
  return result;
}

/** One connection and everything tied to it. */
interface Session {
  client: pg.Client;
  /** Aborted when the connection is lost or discarded; never reused. */
  lost: AbortController;
}

/** Starts listening immediately; failures are retried in the background. */
export function startBallNotificationListener(options: ListenerOptions): BallNotificationListener {
  const timing: ListenerTiming = { ...DEFAULT_LISTENER_TIMING, ...options.timing };
  const name = options.name ?? "app";
  const log = (message: string) => (options.log ?? console.log)(`[realtime-listener:${name}] ${message}`);

  let state: ListenerState = "connecting";
  let listening = false;
  let session: Session | null = null;
  let connectedBefore = false;
  let stopPromise: Promise<void> | null = null;
  const stopping = new AbortController();

  let resolveReady!: (ready: boolean) => void;
  const ready = new Promise<boolean>((resolve) => {
    resolveReady = resolve;
  });

  /** Callbacks run strictly one after another, in arrival order. */
  let queue: Promise<void> = Promise.resolve();
  function enqueue(what: string, callback: () => void | Promise<void>): void {
    queue = queue.then(async () => {
      if (stopping.signal.aborted) return;
      try {
        await callback();
      } catch (error) {
        log(`${what} callback failed (${describe(error)}); continuing`);
      }
    });
  }

  const setState = (next: ListenerState, detail?: string) => {
    if (state === next) return;
    log(`${state} -> ${next}${detail ? ` (${detail})` : ""}`);
    state = next;
  };

  function lose(s: Session, reason: string): void {
    if (s.lost.signal.aborted) return;
    s.lost.abort();
    listening = false;
    if (!stopping.signal.aborted) log(`connection lost: ${reason}`);
    s.client.end().catch(() => {});
  }

  /** The channels LISTENed to, in order. */
  const channels = [
    BALL_NOTIFICATION_CHANNEL,
    ...(options.onLeaderboardNotification ? [LEADERBOARD_NOTIFICATION_CHANNEL] : []),
    ...(options.onChatNotification ? [CHAT_NOTIFICATION_CHANNEL] : []),
    ...(options.onCommentaryNotification ? [COMMENTARY_NOTIFICATION_CHANNEL] : []),
  ];

  function onNotification(message: pg.Notification): void {
    if (message.channel === COMMENTARY_NOTIFICATION_CHANNEL && options.onCommentaryNotification !== undefined) {
      const parsed = parseCommentaryNotification(message.payload);
      if (!parsed.ok) {
        log(`ignored malformed commentary notification: ${parsed.reason} (${Buffer.byteLength(message.payload ?? "")} bytes)`);
        return;
      }
      const onCommentary = options.onCommentaryNotification;
      enqueue("onCommentaryNotification", () => onCommentary(parsed.line));
      return;
    }
    if (message.channel === CHAT_NOTIFICATION_CHANNEL && options.onChatNotification !== undefined) {
      const parsed = parseChatNotification(message.payload);
      if (!parsed.ok) {
        log(`ignored malformed chat notification: ${parsed.reason} (${Buffer.byteLength(message.payload ?? "")} bytes)`);
        return;
      }
      const onChat = options.onChatNotification;
      enqueue("onChatNotification", () => onChat(parsed.message));
      return;
    }
    const leaderboard = message.channel === LEADERBOARD_NOTIFICATION_CHANNEL && options.onLeaderboardNotification !== undefined;
    if (message.channel !== BALL_NOTIFICATION_CHANNEL && !leaderboard) return;
    const parsed = parseBallNotification(message.payload);
    if (!parsed.ok) {
      log(`ignored malformed notification: ${parsed.reason} (${Buffer.byteLength(message.payload ?? "")} bytes)`);
      return;
    }
    const { notification } = parsed;
    if (leaderboard) {
      const onLeaderboard = options.onLeaderboardNotification!;
      enqueue("onLeaderboardNotification", () => onLeaderboard(notification));
      return;
    }
    enqueue("onNotification", () => options.onNotification(notification));
  }

  /** A listening session, or null if connecting or LISTEN failed. */
  async function connect(): Promise<Session | null> {
    setState("connecting");
    const client = new pg.Client({
      connectionString: options.connectionString,
      connectionTimeoutMillis: timing.connectTimeoutMs,
      keepAlive: true,
      application_name: `krikbuzz-ball-listener-${name}`,
    });
    const s: Session = { client, lost: new AbortController() };
    // Attached before connecting: a dropped connection must never crash the process.
    client.on("error", (error) => lose(s, `connection error: ${describe(error)}`));
    client.on("end", () => lose(s, "connection ended"));
    client.on("notification", (message) => {
      if (!s.lost.signal.aborted) onNotification(message);
    });
    session = s;
    try {
      await client.connect();
      for (const channel of channels) await client.query(`LISTEN ${client.escapeIdentifier(channel)}`);
      if (s.lost.signal.aborted || stopping.signal.aborted) return null;
      return s;
    } catch (error) {
      lose(s, `connect or LISTEN failed: ${describe(error)}`);
      return null;
    }
  }

  async function keepalive(s: Session): Promise<void> {
    while (!s.lost.signal.aborted && !stopping.signal.aborted) {
      await sleep(timing.keepaliveIntervalMs, s.lost.signal, stopping.signal);
      if (s.lost.signal.aborted || stopping.signal.aborted) return;
      try {
        await withTimeout(s.client.query("SELECT 1"), timing.keepaliveTimeoutMs, "keepalive");
      } catch (error) {
        lose(s, `keepalive failed: ${error instanceof Error && error.message.startsWith("keepalive") ? error.message : describe(error)}`);
        return;
      }
    }
  }

  async function run(): Promise<void> {
    let failures = 0;
    while (!stopping.signal.aborted) {
      const s = await connect();
      if (s === null) {
        if (stopping.signal.aborted) break;
        failures += 1;
        const delay = fullJitter(Math.min(timing.reconnectMaxDelayMs, timing.reconnectBaseDelayMs * 2 ** (failures - 1)), options.retryRandom);
        setState("reconnecting", `attempt ${failures} failed; retrying in ${delay} ms`);
        await sleep(delay, stopping.signal);
        continue;
      }

      failures = 0;
      listening = true;
      setState("listening");
      const reconnect = connectedBefore;
      connectedBefore = true;
      // Queued before readiness is signalled, so it runs before anything
      // the caller does in response to `ready`.
      if (options.onConnected) {
        const onConnected = options.onConnected;
        enqueue("onConnected", () => onConnected({ reconnect }));
      }
      resolveReady(true);

      await keepalive(s);
      listening = false;
      if (stopping.signal.aborted) break;
      // Lost: wait before reconnecting (counts as the first failure).
      failures = 1;
      // Every instance loses its connection at once when PostgreSQL restarts: jitter spreads their reconnects.
      const lostDelay = fullJitter(timing.reconnectBaseDelayMs, options.retryRandom);
      setState("reconnecting", `retrying in ${lostDelay} ms`);
      await sleep(lostDelay, stopping.signal);
    }
  }

  log("starting");
  const loop = run().catch((error: unknown) => log(`listener loop crashed: ${describe(error)}`));

  async function shutdown(): Promise<void> {
    setState("stopping");
    const wasListening = listening;
    stopping.abort();
    listening = false;
    resolveReady(false); // no-op if already resolved true

    const s = session;
    if (s !== null && !s.lost.signal.aborted) {
      s.lost.abort();
      if (wasListening) {
        try {
          await withTimeout(
            Promise.all(channels.map((channel) => s.client.query(`UNLISTEN ${s.client.escapeIdentifier(channel)}`))),
            2_000,
            "unlisten",
          );
        } catch {
          // Closing the connection unregisters LISTEN anyway.
        }
      }
      // Also aborts a connection attempt still in progress.
      await withTimeout(s.client.end(), 2_000, "disconnect").catch(() => {});
    }
    await settlesWithin(loop, 2_000);
    if (!(await settlesWithin(queue, timing.stopTimeoutMs))) {
      log(`a callback did not finish within ${timing.stopTimeoutMs} ms; continuing shutdown`);
    }
    setState("stopped");
  }

  return {
    get state() {
      return state;
    },
    get isListening() {
      return listening;
    },
    ready,
    stop() {
      stopPromise ??= shutdown();
      return stopPromise;
    },
  };
}
