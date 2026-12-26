import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { unauthenticatedError } from "../../src/errors/unauthenticated.js";
import { Prisma } from "../../src/generated/prisma/client.js";
import type { SubscriberSink, Subscription } from "../../src/modules/realtime/realtime.feed.js";
import {
  attachRealtimeGateway,
  type AuthenticateFn,
  CLOSE_CODES,
  type Gateway,
  type GatewayLimits,
  isLocalhostOrigin,
  parseConnectParams,
} from "../../src/modules/realtime/realtime.gateway.js";
import { type ConnectionLimiter, createConnectionLimiter } from "../../src/modules/realtime/realtime.limits.js";
import { INT4_MAX } from "../../src/modules/simulator/simulator.innings.js";

/**
 * The gateway with a real HTTP server and real ws clients on localhost, but a
 * fake feed manager and a fake authenticator (no database). Connections are
 * anonymous unless a test sends the optional auth message.
 */
const user = (role: "FAN" | "ADMIN") => ({ id: randomUUID(), name: "U", email: "u@example.com", role });

/** Tokens the fake authenticator understands. */
const fakeAuthenticate: AuthenticateFn = async (token) => {
  if (token === "fan") return { user: user("FAN"), expiresAt: new Date(Date.now() + 3_600_000) };
  if (token === "admin") return { user: user("ADMIN"), expiresAt: new Date(Date.now() + 3_600_000) };
  if (token === "soon") return { user: user("FAN"), expiresAt: new Date(Date.now() + 300) };
  if (token === "slow") {
    await new Promise((resolve) => setTimeout(resolve, 400));
    return { user: user("FAN"), expiresAt: new Date(Date.now() + 3_600_000) };
  }
  if (token === "db-down") throw new Error("connection refused");
  throw unauthenticatedError("invalid_token"); // invalid or expired
};

interface FakeSubscription {
  params: { matchId: string; since: number | null; sink: SubscriberSink };
  unsubscribe: ReturnType<typeof vi.fn>;
}

class FakeFeeds {
  readonly subscriptions: FakeSubscription[] = [];
  subscribe(params: { matchId: string; since: number | null; sink: SubscriberSink }): Subscription {
    const record: FakeSubscription = { params, unsubscribe: vi.fn() };
    this.subscriptions.push(record);
    return {
      state: "starting",
      lastQueuedSeq: null,
      lastSentSeq: null,
      unsubscribe: record.unsubscribe,
      closed: new Promise(() => {}),
    } as Subscription;
  }
}

interface Harness {
  server: Server;
  gateway: Gateway;
  feeds: FakeFeeds;
  url: (query: string, path?: string) => string;
  live: { available: boolean };
}

const harnesses: Harness[] = [];
const clients: WebSocket[] = [];

async function startGateway(
  options: {
    limits?: Partial<GatewayLimits>;
    allowedOrigins?: string[];
    allowLocalhostOrigins?: boolean;
    authenticate?: AuthenticateFn;
    upgradeGate?: () => Promise<void>;
    trustedProxyHops?: number;
    limiter?: ConnectionLimiter;
    log?: (message: string) => void;
    isOverloaded?: () => boolean;
  } = {},
): Promise<Harness> {
  const server = createServer((_req, res) => {
    res.statusCode = 404;
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const feeds = new FakeFeeds();
  const live = { available: true };
  const gateway = attachRealtimeGateway({
    server,
    feeds,
    isLiveAvailable: () => live.available,
    isOverloaded: options.isOverloaded,
    allowedOrigins: options.allowedOrigins,
    allowLocalhostOrigins: options.allowLocalhostOrigins,
    authenticate: options.authenticate ?? fakeAuthenticate,
    upgradeGate: options.upgradeGate,
    limits: { authTimeoutMs: 500, heartbeatIntervalMs: 10_000, closeHandshakeTimeoutMs: 1_000, ...options.limits },
    trustedProxyHops: options.trustedProxyHops,
    limiter: options.limiter,
    log: options.log ?? (() => {}),
  });
  const { port } = server.address() as AddressInfo;
  const harness: Harness = {
    server,
    gateway,
    feeds,
    live,
    url: (query, path = "/ws") => `ws://127.0.0.1:${port}${path}${query}`,
  };
  harnesses.push(harness);
  return harness;
}

function connect(url: string, options: WebSocket.ClientOptions = {}): WebSocket {
  const ws = new WebSocket(url, options);
  ws.on("error", () => {});
  clients.push(ws);
  return ws;
}

const opened = (ws: WebSocket) => new Promise<void>((resolve, reject) => {
  ws.once("open", () => resolve());
  ws.once("unexpected-response", (_req, res) => reject(new Error(`HTTP ${res.statusCode}`)));
});

const closed = (ws: WebSocket) =>
  new Promise<{ code: number; reason: string }>((resolve) => {
    if (ws.readyState === WebSocket.CLOSED) return resolve({ code: -1, reason: "" });
    ws.once("close", (code, reason) => resolve({ code, reason: reason.toString() }));
  });

/** The HTTP status of a refused upgrade. */
const refusedWith = (ws: WebSocket) =>
  new Promise<number>((resolve, reject) => {
    ws.once("unexpected-response", (_req, res) => resolve(res.statusCode ?? 0));
    ws.once("open", () => reject(new Error("the upgrade was accepted")));
  });

const messages = (ws: WebSocket): unknown[] => {
  const received: unknown[] = [];
  ws.on("message", (data) => received.push(JSON.parse(data.toString())));
  return received;
};

async function waitUntil(predicate: () => boolean, what: string, timeoutMs = 5_000): Promise<void> {
  const startedAt = Date.now();
  while (!predicate()) {
    if (Date.now() - startedAt > timeoutMs) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const auth = (token: string) => JSON.stringify({ type: "auth", token });

/** Connects anonymously (no token, no message): the query alone subscribes. */
async function subscribed(h: Harness, query = "?matchId=demo", options: WebSocket.ClientOptions = {}) {
  const before = h.feeds.subscriptions.length;
  const ws = connect(h.url(query), options);
  const received = messages(ws);
  await opened(ws);
  await waitUntil(() => h.feeds.subscriptions.length === before + 1, "the subscription");
  return { ws, received, subscription: h.feeds.subscriptions.at(-1)! };
}

/** Subscribes, then sends an optional token and waits until it is verified. */
async function authenticated(h: Harness, query = "?matchId=demo", token = "fan") {
  const result = await subscribed(h, query);
  const before = h.gateway.stats().authenticated;
  result.ws.send(auth(token));
  await waitUntil(() => h.gateway.stats().authenticated === before + 1, "the token to be verified");
  return result;
}

afterEach(async () => {
  for (const ws of clients.splice(0)) ws.terminate();
  for (const h of harnesses.splice(0)) {
    await h.gateway.close();
    await new Promise<void>((resolve) => h.server.close(() => resolve()));
  }
});

describe("parseConnectParams", () => {
  const parse = (query: string) => parseConnectParams(new URL(`http://x/ws${query}`));

  it("accepts a fresh and a reconnect query, ignoring a token parameter", () => {
    expect(parse("?matchId=demo")).toEqual({ ok: true, matchId: "demo", since: null });
    expect(parse("?matchId=demo&since=0")).toEqual({ ok: true, matchId: "demo", since: 0 });
    expect(parse(`?matchId=demo&since=${INT4_MAX}&token=abc`)).toEqual({ ok: true, matchId: "demo", since: INT4_MAX });
    expect(parse(`?matchId=${"m".repeat(64)}`).ok).toBe(true);
  });

  it.each([
    ["a missing matchId", ""],
    ["an empty matchId", "?matchId="],
    ["a matchId over 64 characters", `?matchId=${"m".repeat(65)}`],
    ["two matchIds", "?matchId=a&matchId=b"],
    ["a negative since", "?matchId=demo&since=-1"],
    ["a fractional since", "?matchId=demo&since=1.5"],
    ["a since above INT4", `?matchId=demo&since=${INT4_MAX + 1}`],
    ["a non-numeric since", "?matchId=demo&since=abc"],
    ["an empty since", "?matchId=demo&since="],
    ["a since with leading zeros", "?matchId=demo&since=007"],
    ["two sinces", "?matchId=demo&since=1&since=2"],
  ])("rejects %s", (_label, query) => {
    expect(parse(query).ok).toBe(false);
  });
});

describe("isLocalhostOrigin", () => {
  it.each(["http://localhost:5173", "http://localhost", "https://localhost:8443", "http://127.0.0.1:3000", "http://[::1]:8080"])(
    "accepts %s",
    (origin) => expect(isLocalhostOrigin(origin)).toBe(true),
  );
  it.each([
    "http://localhost.evil.com",
    "http://evil.localhost.com",
    "http://127.0.0.2",
    "ws://localhost:5173",
    "http://localhost:5173/path",
    "null",
    "localhost:5173",
    "",
  ])("rejects %s", (origin) => expect(isLocalhostOrigin(origin)).toBe(false));
});

describe("HTTP upgrade", () => {
  it("upgrades a valid /ws request and subscribes at once, anonymously, from the query alone", async () => {
    const h = await startGateway();
    const { subscription } = await subscribed(h, "?matchId=demo&token=fan");
    expect(subscription.params).toMatchObject({ matchId: "demo", since: null });
    // A token in the query is ignored: the connection stays anonymous.
    expect(h.gateway.stats()).toMatchObject({ connections: 1, unauthenticated: 1, authenticated: 0, subscribed: 1 });
  });

  it.each([
    ["an unsupported path", "?matchId=demo", "/other", 404],
    ["a missing matchId", "", "/ws", 400],
    ["an empty matchId", "?matchId=", "/ws", 400],
    ["a matchId over 64 characters", `?matchId=${"m".repeat(65)}`, "/ws", 400],
    ["a negative since", "?matchId=demo&since=-1", "/ws", 400],
    ["a fractional since", "?matchId=demo&since=1.5", "/ws", 400],
    ["a since above INT4", `?matchId=demo&since=${INT4_MAX + 1}`, "/ws", 400],
  ])("refuses %s with HTTP %i before upgrading", async (_label, query, path, status) => {
    const h = await startGateway();
    expect(await refusedWith(connect(h.url(query, path)))).toBe(status);
    expect(h.gateway.stats().connections).toBe(0);
  });

  it("checks Origin against the allow-list when configured", async () => {
    const h = await startGateway({ allowedOrigins: ["https://app.example.com"] });
    expect(await refusedWith(connect(h.url("?matchId=demo"), { origin: "https://evil.example.com" }))).toBe(403);
    expect(await refusedWith(connect(h.url("?matchId=demo"), { origin: "https://app.example.com.evil.com" }))).toBe(403);
    await opened(connect(h.url("?matchId=demo"), { origin: "https://app.example.com" }));
    await opened(connect(h.url("?matchId=demo"))); // non-browser client: no Origin
  });

  it("allows a request without an Origin header even when no origin is configured", async () => {
    const h = await startGateway();
    await subscribed(h);
  });

  it("accepts no browser origin at all when none is configured and localhost is not allowed (production)", async () => {
    const h = await startGateway();
    for (const origin of ["https://app.example.com", "http://localhost:5173", "null"]) {
      expect(await refusedWith(connect(h.url("?matchId=demo"), { origin }))).toBe(403);
    }
    expect(h.gateway.stats().connections).toBe(0);
  });

  it("accepts localhost origins only when allowed (development), besides the configured ones", async () => {
    const h = await startGateway({ allowLocalhostOrigins: true, allowedOrigins: ["https://app.example.com"] });
    for (const origin of ["http://localhost:5173", "http://127.0.0.1:3000", "http://[::1]:8080", "https://localhost", "https://app.example.com"]) {
      await opened(connect(h.url("?matchId=demo"), { origin }));
    }
    for (const origin of ["http://localhost.evil.com", "http://evil.com", "http://192.168.1.10:5173"]) {
      expect(await refusedWith(connect(h.url("?matchId=demo"), { origin }))).toBe(403);
    }
  });

  it("refuses with 503 while live notifications are unavailable", async () => {
    const h = await startGateway();
    h.live.available = false;
    expect(await refusedWith(connect(h.url("?matchId=demo")))).toBe(503);
    h.live.available = true;
    await opened(connect(h.url("?matchId=demo")));
  });

  it("releases the slot of a malformed handshake that ws refuses itself", async () => {
    const h = await startGateway({ limits: { maxConnections: 1, maxUnauthenticated: 1 } });
    const net = await import("node:net");
    const { port } = h.server.address() as AddressInfo;
    for (let i = 0; i < 3; i += 1) {
      await new Promise<void>((resolve) => {
        const raw = net.connect(port, "127.0.0.1", () => {
          // An upgrade request without Sec-WebSocket-Key.
          raw.write("GET /ws?matchId=demo HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n");
        });
        raw.on("close", () => resolve());
        raw.on("error", () => resolve());
        raw.on("data", () => {});
      });
    }
    await opened(connect(h.url("?matchId=demo"))); // the slot is still free
  });
});

describe("anonymous access and optional tokens", () => {
  it("subscribes an anonymous fresh connection with since = null", async () => {
    const h = await startGateway();
    const { subscription } = await subscribed(h);
    expect(subscription.params).toMatchObject({ matchId: "demo", since: null });
    expect(h.gateway.stats()).toMatchObject({ connections: 1, unauthenticated: 1, authenticated: 0, subscribed: 1 });
  });

  it("subscribes an anonymous reconnect with the supplied cursor", async () => {
    const h = await startGateway();
    const { subscription } = await subscribed(h, "?matchId=demo&since=160");
    expect(subscription.params).toMatchObject({ matchId: "demo", since: 160 });
  });

  it("never closes an anonymous client that sends nothing", async () => {
    const h = await startGateway({ limits: { authTimeoutMs: 100 } });
    const { ws } = await subscribed(h);
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(ws.readyState).toBe(WebSocket.OPEN);
    expect(h.gateway.stats().subscribed).toBe(1);
  });

  it.each(["fan", "admin"])("accepts a valid %s token without changing the subscription", async (token) => {
    const h = await startGateway();
    const { ws, subscription } = await authenticated(h, "?matchId=demo", token);
    expect(ws.readyState).toBe(WebSocket.OPEN);
    expect(h.feeds.subscriptions).toHaveLength(1); // the same subscription, not a new one
    expect(subscription.unsubscribe).not.toHaveBeenCalled();
    expect(h.gateway.stats()).toMatchObject({ connections: 1, unauthenticated: 0, authenticated: 1, subscribed: 1 });
  });

  it.each<[string, (ws: WebSocket) => void, number]>([
    ["an invalid or expired token", (ws) => ws.send(auth("expired")), CLOSE_CODES.UNAUTHENTICATED],
    ["malformed JSON", (ws) => ws.send("{not json"), CLOSE_CODES.BAD_MESSAGE],
    ["a binary message", (ws) => ws.send(Buffer.from(auth("fan"))), CLOSE_CODES.BAD_MESSAGE],
    ["an unexpected message", (ws) => ws.send(JSON.stringify({ type: "hello" })), CLOSE_CODES.BAD_MESSAGE],
    ["a subscription message (none is needed)", (ws) => ws.send(JSON.stringify({ type: "subscribe", matchId: "demo" })), CLOSE_CODES.BAD_MESSAGE],
    ["an auth message with extra fields", (ws) => ws.send(JSON.stringify({ type: "auth", token: "fan", role: "ADMIN" })), CLOSE_CODES.BAD_MESSAGE],
    ["an empty token", (ws) => ws.send(auth("")), CLOSE_CODES.BAD_MESSAGE],
    ["an authentication backend failure", (ws) => ws.send(auth("db-down")), CLOSE_CODES.INTERNAL_ERROR],
  ])("closes on %s and ends the subscription", async (_label, act, code) => {
    const h = await startGateway();
    const { ws, subscription } = await subscribed(h);
    const done = closed(ws);
    act(ws);
    expect((await done).code).toBe(code);
    await waitUntil(() => h.gateway.stats().connections === 0, "cleanup");
    expect(subscription.unsubscribe).toHaveBeenCalledTimes(1);
  });

  it("times out a token whose verification takes too long", async () => {
    const h = await startGateway({ limits: { authTimeoutMs: 200 } });
    const { ws, subscription } = await subscribed(h);
    const done = closed(ws);
    ws.send(auth("slow"));
    expect((await done).code).toBe(CLOSE_CODES.AUTH_TIMEOUT);
    await new Promise((resolve) => setTimeout(resolve, 400)); // the slow check finishes afterwards
    expect(subscription.unsubscribe).toHaveBeenCalledTimes(1);
    expect(h.gateway.stats().authenticated).toBe(0);
  });

  it("accepts exactly one auth message", async () => {
    const h = await startGateway();
    const { ws, subscription } = await authenticated(h);
    const done = closed(ws);
    ws.send(auth("fan"));
    expect((await done).code).toBe(CLOSE_CODES.BAD_MESSAGE);
    expect(h.feeds.subscriptions).toHaveLength(1);
    await waitUntil(() => subscription.unsubscribe.mock.calls.length === 1, "unsubscribe");
  });
});

describe("feed transport", () => {
  it("delivers what the feed sends, in order, unchanged", async () => {
    const h = await startGateway();
    const { received, subscription } = await subscribed(h);
    const sink = subscription.params.sink;
    await sink.send(JSON.stringify({ type: "ready", lastSeq: 3 }));
    await sink.send(JSON.stringify({ type: "ball", seq: 4 }));
    await sink.send(JSON.stringify({ type: "ball", seq: 5 }));
    await waitUntil(() => received.length === 3, "three messages");
    expect(received).toEqual([{ type: "ready", lastSeq: 3 }, { type: "ball", seq: 4 }, { type: "ball", seq: 5 }]);
  });

  it.each([
    ["match_not_found", CLOSE_CODES.MATCH_NOT_FOUND],
    ["invalid_cursor", CLOSE_CODES.INVALID_CURSOR],
    ["slow_consumer", CLOSE_CODES.TRY_AGAIN_LATER],
    ["send_failed", CLOSE_CODES.INTERNAL_ERROR],
    ["unavailable", CLOSE_CODES.INTERNAL_ERROR],
    ["shutdown", CLOSE_CODES.GOING_AWAY],
  ] as const)("maps the feed's %s to close code %i", async (reason, code) => {
    const h = await startGateway();
    const { ws, subscription } = await subscribed(h);
    const done = closed(ws);
    subscription.params.sink.close(reason);
    expect((await done).code).toBe(code);
    await waitUntil(() => h.gateway.stats().connections === 0, "cleanup");
    expect(subscription.unsubscribe).toHaveBeenCalledTimes(1);
  });

  it("rejects sends on a connection that is closing or closed", async () => {
    const h = await startGateway();
    const { ws, subscription } = await subscribed(h);
    ws.close();
    await waitUntil(() => h.gateway.stats().connections === 0, "cleanup");
    await expect(subscription.params.sink.send("{}")).rejects.toThrow();
  });
});

describe("lifecycle", () => {
  it("closes with 4401 when the token expires during the connection", async () => {
    const h = await startGateway();
    const { ws, subscription } = await authenticated(h, "?matchId=demo", "soon");
    const result = await closed(ws);
    expect(result).toEqual({ code: CLOSE_CODES.UNAUTHENTICATED, reason: "token expired" });
    await waitUntil(() => h.gateway.stats().connections === 0, "cleanup");
    expect(subscription.unsubscribe).toHaveBeenCalledTimes(1);
  });

  it("pings at the heartbeat interval and keeps a responsive client", async () => {
    const h = await startGateway({ limits: { heartbeatIntervalMs: 100 } });
    const { ws } = await subscribed(h);
    let pings = 0;
    ws.on("ping", () => {
      pings += 1;
    });
    await waitUntil(() => pings >= 4, "four pings");
    expect(ws.readyState).toBe(WebSocket.OPEN);
    expect(h.gateway.stats().subscribed).toBe(1);
  });

  it("terminates a client that does not answer pings", async () => {
    const h = await startGateway({ limits: { heartbeatIntervalMs: 100 } });
    const { ws } = await subscribed(h, "?matchId=demo", { autoPong: false });
    expect((await closed(ws)).code).toBe(1006); // terminated, no close frame
    await waitUntil(() => h.gateway.stats().connections === 0, "cleanup");
    expect(h.feeds.subscriptions[0]!.unsubscribe).toHaveBeenCalledTimes(1);
  });

  it("enforces the total connection limit", async () => {
    const h = await startGateway({ limits: { maxConnections: 2, maxUnauthenticated: 10 } });
    await subscribed(h);
    await subscribed(h);
    expect(await refusedWith(connect(h.url("?matchId=demo")))).toBe(503);
  });

  it("enforces the anonymous connection limit, freeing a slot once a client's optional token is verified", async () => {
    const h = await startGateway({ limits: { maxConnections: 10, maxUnauthenticated: 1 } });
    const first = await subscribed(h);
    expect(await refusedWith(connect(h.url("?matchId=demo")))).toBe(503);
    first.ws.send(auth("fan"));
    await waitUntil(() => h.gateway.stats().authenticated === 1, "the first to authenticate");
    await opened(connect(h.url("?matchId=demo")));
  });

  it("closes a client whose transport buffer exceeds the limit, with 1013", async () => {
    const h = await startGateway({ limits: { maxBufferedBytes: 64 * 1024 } });
    const { ws, subscription } = await subscribed(h);
    const socket = (ws as unknown as { _socket: { pause(): void; resume(): void } })._socket;
    socket.pause(); // the client stops reading
    const done = closed(ws);
    const big = JSON.stringify({ type: "ball", padding: "x".repeat(256 * 1024) });
    let rejected = false;
    for (let i = 0; i < 200 && !rejected; i += 1) {
      await Promise.race([
        Promise.resolve()
          .then(() => subscription.params.sink.send(big))
          .catch(() => {
          rejected = true;
        }),
        new Promise((resolve) => setTimeout(resolve, 20)),
      ]);
    }
    expect(rejected).toBe(true);
    expect(h.gateway.stats().subscribed).toBe(0);
    socket.resume();
    expect((await done).code).toBe(CLOSE_CODES.TRY_AGAIN_LATER);
    await waitUntil(() => h.gateway.stats().connections === 0, "cleanup");
    expect(subscription.unsubscribe).toHaveBeenCalledTimes(1);
  });

  it("cleans up after a socket error (a protocol violation by the client)", async () => {
    const h = await startGateway();
    const { ws, subscription } = await subscribed(h);
    const socket = (ws as unknown as { _socket: { write(data: Buffer): void } })._socket;
    socket.write(Buffer.from([0x81, 0x02, 0x68, 0x69])); // an unmasked text frame: invalid from a client
    await waitUntil(() => h.gateway.stats().connections === 0, "cleanup");
    expect(subscription.unsubscribe).toHaveBeenCalledTimes(1);
    expect(h.gateway.stats().timers).toBe(0);
  });

  it("unsubscribes exactly once when the client disconnects", async () => {
    const h = await startGateway();
    const { ws, subscription } = await subscribed(h);
    ws.close();
    await waitUntil(() => h.gateway.stats().connections === 0, "cleanup");
    expect(subscription.unsubscribe).toHaveBeenCalledTimes(1);
    expect(h.gateway.stats()).toEqual({ connections: 0, pendingUpgrades: 0, unauthenticated: 0, authenticated: 0, subscribed: 0, timers: 0 });
  });

  it("shuts down: refuses new upgrades, closes every client with 1001, and leaves no timers", async () => {
    const h = await startGateway({ limits: { heartbeatIntervalMs: 100 } });
    const a = await authenticated(h);
    const b = await subscribed(h); // anonymous
    const closes = [closed(a.ws), closed(b.ws)];
    const shutdown = h.gateway.close();
    expect(await refusedWith(connect(h.url("?matchId=demo")))).toBe(503);
    await shutdown;
    expect((await Promise.all(closes)).map((c) => c.code)).toEqual([CLOSE_CODES.GOING_AWAY, CLOSE_CODES.GOING_AWAY]);
    expect(a.subscription.unsubscribe).toHaveBeenCalledTimes(1);
    expect(b.subscription.unsubscribe).toHaveBeenCalledTimes(1);
    expect(h.gateway.stats()).toEqual({ connections: 0, pendingUpgrades: 0, unauthenticated: 0, authenticated: 0, subscribed: 0, timers: 0 });
    await h.gateway.close(); // idempotent
  });
});

describe("shutdown with an upgrade in progress", () => {
  /** An upgrade gate the test releases by hand. */
  function heldGate() {
    const held: (() => void)[] = [];
    return {
      gate: () => new Promise<void>((resolve) => held.push(resolve)),
      releaseAll: () => held.splice(0).forEach((resolve) => resolve()),
      count: () => held.length,
    };
  }

  /** A client whose handshake may never complete: records whether it ever opened. */
  function pendingClient(url: string) {
    const ws = connect(url);
    const outcome = { opened: false, ended: false };
    ws.on("open", () => (outcome.opened = true));
    ws.on("close", () => (outcome.ended = true));
    ws.on("error", () => (outcome.ended = true));
    return outcome;
  }

  it("destroys a pending upgrade and creates no WebSocket when it completes after shutdown", async () => {
    const held = heldGate();
    const h = await startGateway({ upgradeGate: held.gate });
    const client = pendingClient(h.url("?matchId=demo"));
    await waitUntil(() => h.gateway.stats().pendingUpgrades === 1 && held.count() === 1, "the upgrade to be pending");

    await h.gateway.close(); // completes without waiting for the held upgrade
    expect(h.gateway.stats()).toEqual({ connections: 0, pendingUpgrades: 0, unauthenticated: 0, authenticated: 0, subscribed: 0, timers: 0 });
    await waitUntil(() => client.ended, "the pending client to be disconnected");

    held.releaseAll(); // the held upgrade resumes after shutdown
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(client.opened).toBe(false);
    expect(h.gateway.stats()).toEqual({ connections: 0, pendingUpgrades: 0, unauthenticated: 0, authenticated: 0, subscribed: 0, timers: 0 });
  });

  it("does not finish shutting down before a pending upgrade released mid-shutdown is settled", async () => {
    const held = heldGate();
    const h = await startGateway({ upgradeGate: held.gate });
    const client = pendingClient(h.url("?matchId=demo"));
    await waitUntil(() => held.count() === 1, "the upgrade to be pending");

    const shutdown = h.gateway.close();
    held.releaseAll(); // completes while close() is running
    await shutdown;
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(client.opened).toBe(false);
    expect(h.gateway.stats()).toEqual({ connections: 0, pendingUpgrades: 0, unauthenticated: 0, authenticated: 0, subscribed: 0, timers: 0 });
  });

  it("closes established clients with 1001 while destroying pending upgrades", async () => {
    const held = heldGate();
    let holdNext = false;
    const h = await startGateway({ upgradeGate: () => (holdNext ? held.gate() : Promise.resolve()) });
    const established = await subscribed(h);
    holdNext = true;
    const client = pendingClient(h.url("?matchId=demo"));
    await waitUntil(() => h.gateway.stats().pendingUpgrades === 1, "the second upgrade to be pending");
    expect(h.gateway.stats().connections).toBe(1);

    const closedEstablished = closed(established.ws);
    await h.gateway.close();
    expect((await closedEstablished).code).toBe(CLOSE_CODES.GOING_AWAY);
    expect(established.subscription.unsubscribe).toHaveBeenCalledTimes(1);
    held.releaseAll();
    await waitUntil(() => client.ended, "the pending client to be disconnected");
    expect(client.opened).toBe(false);
    expect(h.gateway.stats()).toEqual({ connections: 0, pendingUpgrades: 0, unauthenticated: 0, authenticated: 0, subscribed: 0, timers: 0 });
    await h.gateway.close(); // still idempotent
  });

  it("counts a pending upgrade against the connection limits and releases it exactly once", async () => {
    const held = heldGate();
    const h = await startGateway({ upgradeGate: held.gate, limits: { maxConnections: 1, maxUnauthenticated: 1 } });
    pendingClient(h.url("?matchId=demo"));
    await waitUntil(() => h.gateway.stats().pendingUpgrades === 1, "the upgrade to be pending");
    expect(await refusedWith(connect(h.url("?matchId=demo")))).toBe(503); // the slot is reserved

    held.releaseAll();
    await waitUntil(() => h.gateway.stats().connections === 1, "the upgrade to complete");
    expect(h.gateway.stats().pendingUpgrades).toBe(0);
  });
});

/** The HTTP status and Retry-After header of a refused upgrade. */
const refusal = (ws: WebSocket) =>
  new Promise<{ status: number; retryAfter: string | undefined }>((resolve, reject) => {
    ws.once("unexpected-response", (_req, res) =>
      resolve({ status: res.statusCode ?? 0, retryAfter: res.headers["retry-after"] as string | undefined }),
    );
    ws.once("open", () => reject(new Error("the upgrade was accepted")));
  });

/** A connection whose upgrade request carries an X-Forwarded-For header. */
const forwarded = (h: Harness, forwardedFor: string) =>
  connect(h.url("?matchId=demo"), { headers: { "x-forwarded-for": forwardedFor } });

/** A limiter for observing the gateway's per-address bookkeeping. */
const observedLimiter = () =>
  createConnectionLimiter({
    maxConnectionsPerIp: 20,
    maxUnauthenticatedPerIp: 10,
    maxConnectionsPerUser: 5,
    maxUpgradesPerIpPerMinute: 1_000,
  });

const limiterIsEmpty = (limiter: ConnectionLimiter) => {
  const stats = limiter.stats();
  return stats.ips === 0 && stats.users === 0 && stats.connections === 0 && stats.unauthenticated === 0;
};

describe("per-address connection limits", () => {
  it("refuses with 429 once an address has its maximum of connections, until one closes", async () => {
    const h = await startGateway({ limits: { maxConnectionsPerIp: 2, maxUnauthenticatedPerIp: 2 } });
    const first = await subscribed(h);
    await subscribed(h);
    expect(await refusedWith(connect(h.url("?matchId=demo")))).toBe(429);
    first.ws.close();
    await waitUntil(() => h.gateway.stats().connections === 1, "cleanup");
    await opened(connect(h.url("?matchId=demo")));
  });

  it("refuses with 429 once an address has its maximum of anonymous connections, until one's token is verified", async () => {
    const h = await startGateway({ limits: { maxConnectionsPerIp: 5, maxUnauthenticatedPerIp: 1 } });
    const first = await subscribed(h);
    expect(await refusedWith(connect(h.url("?matchId=demo")))).toBe(429);
    first.ws.send(auth("fan"));
    await waitUntil(() => h.gateway.stats().authenticated === 1, "the first to authenticate");
    await opened(connect(h.url("?matchId=demo")));
  });

  it("keeps an unauthenticated slot counted until the refused socket is cleaned up", async () => {
    const limiter = observedLimiter();
    const h = await startGateway({ limiter, limits: { closeHandshakeTimeoutMs: 300 } });
    const ws = connect(h.url("?matchId=demo"));
    await opened(ws);
    (ws as unknown as { _socket: { pause(): void } })._socket.pause(); // never answers the close frame
    ws.send(JSON.stringify({ type: "auth", token: "expired" }));
    await waitUntil(() => h.gateway.stats().unauthenticated === 0, "the close to start");
    // The instance count drops when closing starts; the address keeps its slot until cleanup.
    expect(h.gateway.stats().connections).toBe(1);
    expect(limiter.stats()).toMatchObject({ connections: 1, unauthenticated: 1 });
    await waitUntil(() => h.gateway.stats().connections === 0, "termination after the close timeout");
    expect(limiterIsEmpty(limiter)).toBe(true);
  });

  it("counts a pending upgrade against its address", async () => {
    const held: (() => void)[] = [];
    const h = await startGateway({
      upgradeGate: () => new Promise<void>((resolve) => held.push(resolve)),
      limits: { maxConnectionsPerIp: 1, maxUnauthenticatedPerIp: 1 },
    });
    connect(h.url("?matchId=demo"));
    await waitUntil(() => h.gateway.stats().pendingUpgrades === 1, "the upgrade to be pending");
    expect(await refusedWith(connect(h.url("?matchId=demo")))).toBe(429);
    held.splice(0).forEach((resolve) => resolve());
    await waitUntil(() => h.gateway.stats().connections === 1, "the upgrade to complete");
  });

  it("applies the instance limits (503) before the per-address limits (429)", async () => {
    const h = await startGateway({ limits: { maxConnections: 1, maxConnectionsPerIp: 1, maxUnauthenticatedPerIp: 1 } });
    await opened(connect(h.url("?matchId=demo")));
    expect(await refusedWith(connect(h.url("?matchId=demo")))).toBe(503);
  });

  it("keeps other addresses unaffected", async () => {
    const h = await startGateway({ trustedProxyHops: 1, limits: { maxConnectionsPerIp: 1, maxUnauthenticatedPerIp: 1 } });
    await opened(forwarded(h, "203.0.113.1"));
    expect(await refusedWith(forwarded(h, "203.0.113.1"))).toBe(429);
    await opened(forwarded(h, "203.0.113.2"));
  });
});

describe("upgrade rate limit", () => {
  it("refuses with 429 and Retry-After once an address exceeds its attempts per minute", async () => {
    const h = await startGateway({ limits: { maxUpgradesPerIpPerMinute: 3 } });
    for (let i = 0; i < 3; i += 1) await opened(connect(h.url("?matchId=demo")));
    expect(await refusal(connect(h.url("?matchId=demo")))).toEqual({ status: 429, retryAfter: "20" });
  });

  it("counts refused and malformed attempts too", async () => {
    const h = await startGateway({ limits: { maxUpgradesPerIpPerMinute: 2 } });
    expect(await refusedWith(connect(h.url("?matchId=demo", "/other")))).toBe(404);
    expect(await refusedWith(connect(h.url("")))).toBe(400);
    expect((await refusal(connect(h.url("?matchId=demo")))).status).toBe(429);
    expect(h.gateway.stats().connections).toBe(0);
  });

  it("rate-limits per address", async () => {
    const h = await startGateway({ trustedProxyHops: 1, limits: { maxUpgradesPerIpPerMinute: 1 } });
    await opened(forwarded(h, "203.0.113.1"));
    expect(await refusedWith(forwarded(h, "203.0.113.1"))).toBe(429);
    await opened(forwarded(h, "203.0.113.2"));
  });
});

describe("client address and proxy trust", () => {
  it("ignores X-Forwarded-For by default and warns once", async () => {
    const logged: string[] = [];
    const h = await startGateway({ log: (m) => logged.push(m), limits: { maxConnectionsPerIp: 1, maxUnauthenticatedPerIp: 1 } });
    await opened(forwarded(h, "203.0.113.1"));
    // A forged header does not give the same socket address a new budget.
    expect(await refusedWith(forwarded(h, "203.0.113.2"))).toBe(429);
    expect(logged.filter((m) => m.includes("X-Forwarded-For"))).toHaveLength(1);
    expect(logged.join("\n")).not.toContain("203.0.113");
  });

  it("uses the address appended by a trusted proxy, not one supplied by the client", async () => {
    const h = await startGateway({ trustedProxyHops: 1, limits: { maxConnectionsPerIp: 1, maxUnauthenticatedPerIp: 1 } });
    await opened(forwarded(h, "198.51.100.1, 203.0.113.1"));
    expect(await refusedWith(forwarded(h, "198.51.100.2, 203.0.113.1"))).toBe(429);
  });

  it("groups IPv6 clients by /64, so rotating addresses does not bypass the limit", async () => {
    const h = await startGateway({ trustedProxyHops: 1, limits: { maxConnectionsPerIp: 1, maxUnauthenticatedPerIp: 1 } });
    await opened(forwarded(h, "2001:db8:1:2::a"));
    expect(await refusedWith(forwarded(h, "2001:db8:1:2::b"))).toBe(429);
    expect(await refusedWith(forwarded(h, "2001:DB8:1:2:ffff:ffff:ffff:ffff"))).toBe(429);
    await opened(forwarded(h, "2001:db8:1:3::a")); // a different /64
  });

  it("counts an IPv4-mapped IPv6 address as the IPv4 address", async () => {
    const h = await startGateway({ trustedProxyHops: 1, limits: { maxConnectionsPerIp: 1, maxUnauthenticatedPerIp: 1 } });
    await opened(forwarded(h, "::ffff:203.0.113.9"));
    expect(await refusedWith(forwarded(h, "203.0.113.9"))).toBe(429);
  });

  it("counts a request with an invalid forwarded entry under the socket address", async () => {
    const h = await startGateway({ trustedProxyHops: 1, limits: { maxConnectionsPerIp: 1, maxUnauthenticatedPerIp: 1 } });
    await opened(forwarded(h, "not-an-ip"));
    expect(await refusedWith(connect(h.url("?matchId=demo")))).toBe(429); // same socket address, no header
  });

  it.each([-1, 1.5, 11])("rejects trustedProxyHops = %s", (hops) => {
    const options = { server: createServer(), feeds: new FakeFeeds(), isLiveAvailable: () => true, log: () => {} };
    expect(() => attachRealtimeGateway({ ...options, trustedProxyHops: hops })).toThrow(RangeError);
  });
});

describe("per-address slots are released on every exit path", () => {
  it.each<[string, (ws: WebSocket) => void]>([
    ["the client closing", (ws) => ws.close()],
    ["an invalid token (4401)", (ws) => ws.send(auth("expired"))],
    ["a malformed message (4400)", (ws) => ws.send("{not json")],
    ["an authentication backend failure (1011)", (ws) => ws.send(JSON.stringify({ type: "auth", token: "db-down" }))],
    ["the client vanishing", (ws) => ws.terminate()],
  ])("anonymous: %s", async (_label, act) => {
    const limiter = observedLimiter();
    const h = await startGateway({ limiter });
    const ws = connect(h.url("?matchId=demo"));
    await opened(ws);
    expect(limiter.stats()).toMatchObject({ ips: 1, connections: 1, unauthenticated: 1 });
    act(ws);
    await waitUntil(() => h.gateway.stats().connections === 0 && limiterIsEmpty(limiter), "cleanup");
  });

  it.each<[string, (ws: WebSocket, h: Harness) => void]>([
    ["the client closing", (ws) => ws.close()],
    ["the client vanishing", (ws) => ws.terminate()],
    ["a second auth message (4400)", (ws) => ws.send(JSON.stringify({ type: "auth", token: "fan" }))],
    ["the feed ending the subscription", (_ws, h) => h.feeds.subscriptions[0]!.params.sink.close("slow_consumer")],
    ["a socket error", (ws) => (ws as unknown as { _socket: { write(data: Buffer): void } })._socket.write(Buffer.from([0x81, 0x02, 0x68, 0x69]))],
  ])("with a verified token: %s", async (_label, act) => {
    const limiter = observedLimiter();
    const h = await startGateway({ limiter });
    const { ws } = await authenticated(h);
    expect(limiter.stats()).toMatchObject({ ips: 1, connections: 1, unauthenticated: 0 });
    act(ws, h);
    await waitUntil(() => h.gateway.stats().connections === 0 && limiterIsEmpty(limiter), "cleanup");
  });

  it("the token verification timeout", async () => {
    const limiter = observedLimiter();
    const h = await startGateway({ limiter, limits: { authTimeoutMs: 100 } });
    const { ws } = await subscribed(h);
    ws.send(auth("slow"));
    expect((await closed(ws)).code).toBe(CLOSE_CODES.AUTH_TIMEOUT);
    await waitUntil(() => limiterIsEmpty(limiter), "cleanup");
  });

  it("token expiry", async () => {
    const limiter = observedLimiter();
    const h = await startGateway({ limiter });
    const { ws } = await authenticated(h, "?matchId=demo", "soon");
    expect((await closed(ws)).code).toBe(CLOSE_CODES.UNAUTHENTICATED);
    await waitUntil(() => limiterIsEmpty(limiter), "cleanup");
  });

  it("a missed heartbeat", async () => {
    const limiter = observedLimiter();
    const h = await startGateway({ limiter, limits: { heartbeatIntervalMs: 100 } });
    const { ws } = await subscribed(h, "?matchId=demo", { autoPong: false });
    expect((await closed(ws)).code).toBe(1006);
    await waitUntil(() => limiterIsEmpty(limiter), "cleanup");
  });

  it("a client that does not complete the close handshake", async () => {
    const limiter = observedLimiter();
    const h = await startGateway({ limiter, limits: { closeHandshakeTimeoutMs: 100 } });
    const ws = connect(h.url("?matchId=demo"));
    await opened(ws);
    const socket = (ws as unknown as { _socket: { pause(): void } })._socket;
    socket.pause(); // never reads the close frame
    ws.send(JSON.stringify({ type: "auth", token: "expired" }));
    await waitUntil(() => h.gateway.stats().connections === 0, "termination after the close timeout", 3_000);
    expect(limiterIsEmpty(limiter)).toBe(true);
  });

  it("shutdown, for open and pending connections", async () => {
    const limiter = observedLimiter();
    const held: (() => void)[] = [];
    let holdNext = false;
    const h = await startGateway({ limiter, upgradeGate: () => (holdNext ? new Promise<void>((r) => held.push(r)) : Promise.resolve()) });
    await authenticated(h);
    await opened(connect(h.url("?matchId=demo")));
    holdNext = true;
    connect(h.url("?matchId=demo"));
    await waitUntil(() => held.length === 1, "a pending upgrade");
    expect(limiter.stats()).toMatchObject({ connections: 3, unauthenticated: 2 });
    await h.gateway.close();
    expect(limiterIsEmpty(limiter)).toBe(true);
    held.splice(0).forEach((resolve) => resolve()); // completes after shutdown
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(limiterIsEmpty(limiter)).toBe(true);
  });

  it("a pending upgrade completing during shutdown", async () => {
    const limiter = observedLimiter();
    const held: (() => void)[] = [];
    const h = await startGateway({ limiter, upgradeGate: () => new Promise<void>((r) => held.push(r)) });
    connect(h.url("?matchId=demo"));
    await waitUntil(() => held.length === 1, "a pending upgrade");
    const shutdown = h.gateway.close();
    held.splice(0).forEach((resolve) => resolve());
    await shutdown;
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(limiterIsEmpty(limiter)).toBe(true);
  });

  it("a client aborting while its upgrade is pending", async () => {
    const limiter = observedLimiter();
    const held: (() => void)[] = [];
    const h = await startGateway({ limiter, upgradeGate: () => new Promise<void>((r) => held.push(r)) });
    const ws = connect(h.url("?matchId=demo"));
    await waitUntil(() => held.length === 1, "a pending upgrade");
    expect(limiter.stats().connections).toBe(1);
    ws.terminate();
    await new Promise((resolve) => setTimeout(resolve, 50));
    held.splice(0).forEach((resolve) => resolve()); // the upgrade resumes after the client left
    await waitUntil(
      () => h.gateway.stats().pendingUpgrades === 0 && h.gateway.stats().connections === 0 && limiterIsEmpty(limiter),
      "the slot to be released",
    );
  });

  it("the upgrade gate failing", async () => {
    const limiter = observedLimiter();
    const h = await startGateway({ limiter, upgradeGate: () => Promise.reject(new Error("refused")) });
    const ws = connect(h.url("?matchId=demo"));
    await closed(ws);
    await waitUntil(() => h.gateway.stats().pendingUpgrades === 0 && limiterIsEmpty(limiter), "the slot to be released");
  });

  it("a malformed handshake that ws refuses itself", async () => {
    const limiter = observedLimiter();
    const h = await startGateway({ limiter });
    const net = await import("node:net");
    const { port } = h.server.address() as AddressInfo;
    for (let i = 0; i < 3; i += 1) {
      await new Promise<void>((resolve) => {
        const raw = net.connect(port, "127.0.0.1", () => {
          raw.write("GET /ws?matchId=demo HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n");
        });
        raw.on("close", () => resolve());
        raw.on("error", () => resolve());
        raw.on("data", () => {});
      });
    }
    await waitUntil(() => limiterIsEmpty(limiter), "the slots to be released");
  });

  it("a refused upgrade takes no slot", async () => {
    const limiter = observedLimiter();
    const h = await startGateway({ limiter, allowedOrigins: ["https://app.example.com"] });
    expect(await refusedWith(connect(h.url("?matchId=demo"), { origin: "https://evil.example.com" }))).toBe(403);
    h.live.available = false;
    expect(await refusedWith(connect(h.url("?matchId=demo")))).toBe(503);
    expect(limiterIsEmpty(limiter)).toBe(true);
  });
});

describe("per-user connection limit", () => {
  const LIMITER_DEFAULTS = { maxConnectionsPerIp: 20, maxUnauthenticatedPerIp: 10, maxConnectionsPerUser: 5, maxUpgradesPerIpPerMinute: 1_000 };

  /** "user:<id>" authenticates as the FAN <id>; other tokens as fakeAuthenticate does. */
  const asUser: AuthenticateFn = async (token) => {
    if (!token.startsWith("user:")) return fakeAuthenticate(token);
    return { user: { id: token.slice(5), name: "U", email: "u@example.com", role: "FAN" }, expiresAt: new Date(Date.now() + 3_600_000) };
  };

  /** Subscribes anonymously, sends `token`, and resolves once it is verified or the connection closes. */
  async function attempt(h: Harness, token: string) {
    const { ws } = await subscribed(h);
    const before = h.gateway.stats().authenticated;
    const done = closed(ws);
    ws.send(auth(token));
    let closedWith: { code: number; reason: string } | undefined;
    void done.then((c) => (closedWith = c));
    await waitUntil(() => closedWith !== undefined || h.gateway.stats().authenticated > before, "an outcome");
    return { ws, outcome: closedWith === undefined ? { authenticated: true } : { closed: closedWith } };
  }

  it("closes a user's connection beyond the default of 5 with 4429; anonymous connections are never counted", async () => {
    const h = await startGateway({ authenticate: asUser });
    for (let i = 0; i < 5; i += 1) expect((await attempt(h, "user:u1")).outcome).toEqual({ authenticated: true });
    const sixth = await attempt(h, "user:u1");
    expect(sixth.outcome).toEqual({ closed: { code: CLOSE_CODES.TOO_MANY_CONNECTIONS, reason: "too many connections" } });
    await waitUntil(() => h.gateway.stats().connections === 5, "the refused connection's cleanup");
    expect(h.gateway.stats().authenticated).toBe(5);
    for (let i = 0; i < 3; i += 1) await subscribed(h); // anonymous connections are not limited per user
    expect((await attempt(h, "user:u2")).outcome).toEqual({ authenticated: true }); // other users are unaffected
  });

  it("frees the user's slot once one of the connections closes", async () => {
    const h = await startGateway({ authenticate: asUser, limits: { maxConnectionsPerUser: 1 } });
    const first = await attempt(h, "user:u1");
    expect((await attempt(h, "user:u1")).outcome).toMatchObject({ closed: { code: CLOSE_CODES.TOO_MANY_CONNECTIONS } });
    first.ws.close();
    await waitUntil(() => h.gateway.stats().connections === 0, "cleanup");
    expect((await attempt(h, "user:u1")).outcome).toEqual({ authenticated: true });
  });

  it("lets exactly one of two concurrent authentications take the last slot", async () => {
    const release: (() => void)[] = [];
    const gated: AuthenticateFn = async (token) => {
      if (token === "gated") await new Promise<void>((resolve) => release.push(resolve));
      return asUser("user:u1");
    };
    const h = await startGateway({ authenticate: gated, limits: { maxConnectionsPerUser: 2 } });
    expect((await attempt(h, "fast")).outcome).toEqual({ authenticated: true }); // one slot left

    const racers = [(await subscribed(h)).ws, (await subscribed(h)).ws];
    const outcomes = racers.map((ws) => closed(ws));
    for (const ws of racers) ws.send(auth("gated"));
    await waitUntil(() => release.length === 2, "both verifications to be in flight");
    release.splice(0).forEach((resolve) => resolve()); // both resolve in the same turn
    await waitUntil(() => h.gateway.stats().authenticated === 2 && h.gateway.stats().connections === 2, "the race to settle");
    const first = await Promise.race(outcomes);
    expect(first.code).toBe(CLOSE_CODES.TOO_MANY_CONNECTIONS);
    expect(h.gateway.stats().subscribed).toBe(2);
  });

  it("counts a user across client addresses", async () => {
    const h = await startGateway({ authenticate: asUser, trustedProxyHops: 1, limits: { maxConnectionsPerUser: 1 } });
    const send = async (forwardedFor: string) => {
      const ws = forwarded(h, forwardedFor);
      await opened(ws);
      const done = closed(ws);
      ws.send(auth("user:u1"));
      return done;
    };
    void send("203.0.113.1");
    await waitUntil(() => h.gateway.stats().authenticated === 1, "the first verified token");
    expect((await send("198.51.100.1")).code).toBe(CLOSE_CODES.TOO_MANY_CONNECTIONS);
  });

  it("takes no user slot for a connection closed while its authentication was in flight", async () => {
    const slow: AuthenticateFn = async (token) => {
      if (token === "slow-u1") await new Promise((resolve) => setTimeout(resolve, 300));
      return asUser("user:u1");
    };
    const limiter = createConnectionLimiter({ ...LIMITER_DEFAULTS, maxConnectionsPerUser: 1 });
    const h = await startGateway({ authenticate: slow, limiter, limits: { authTimeoutMs: 100 } });
    const { ws } = await subscribed(h);
    const done = closed(ws);
    ws.send(auth("slow-u1"));
    expect((await done).code).toBe(CLOSE_CODES.AUTH_TIMEOUT);
    await new Promise((resolve) => setTimeout(resolve, 400)); // the verification finishes afterwards
    expect(limiter.stats().users).toBe(0);
    expect((await attempt(h, "fast")).outcome).toEqual({ authenticated: true });
  });

  it("does not count a rejected token (4401) against any user", async () => {
    const limiter = createConnectionLimiter({ ...LIMITER_DEFAULTS, maxConnectionsPerUser: 1 });
    const h = await startGateway({ authenticate: asUser, limiter });
    expect((await attempt(h, "expired")).outcome).toMatchObject({ closed: { code: CLOSE_CODES.UNAUTHENTICATED } });
    expect(limiter.stats().users).toBe(0);
  });

  it("counts an ADMIN token like any other user: no role is refused", async () => {
    const limiter = createConnectionLimiter({ ...LIMITER_DEFAULTS, maxConnectionsPerUser: 1 });
    const h = await startGateway({ authenticate: asUser, limiter });
    expect((await attempt(h, "admin")).outcome).toEqual({ authenticated: true });
    expect(limiter.stats().users).toBe(1);
  });

  it("releases every slot of a 4429 connection and of the user's other connections", async () => {
    const limiter = createConnectionLimiter({ ...LIMITER_DEFAULTS, maxConnectionsPerUser: 2 });
    const h = await startGateway({ authenticate: asUser, limiter });
    const a = await attempt(h, "user:u1");
    const b = await attempt(h, "user:u1");
    expect((await attempt(h, "user:u1")).outcome).toMatchObject({ closed: { code: CLOSE_CODES.TOO_MANY_CONNECTIONS } });
    await waitUntil(() => h.gateway.stats().connections === 2, "the refused connection's cleanup");
    expect(limiter.stats()).toMatchObject({ users: 1, connections: 2, unauthenticated: 0 });
    a.ws.close();
    b.ws.close();
    await waitUntil(() => h.gateway.stats().connections === 0 && limiterIsEmpty(limiter), "cleanup");
  });
});

describe("replay admission", () => {
  it("closes a connection the feed turned away as replay_busy with 1013 and reason \"server busy\"", async () => {
    const h = await startGateway();
    const { ws, subscription } = await subscribed(h, "?matchId=demo&since=5");
    const done = closed(ws);
    subscription.params.sink.close("replay_busy");
    expect(await done).toEqual({ code: CLOSE_CODES.TRY_AGAIN_LATER, reason: "server busy" });
    await waitUntil(() => h.gateway.stats().connections === 0, "cleanup");
    expect(subscription.unsubscribe).toHaveBeenCalledTimes(1);
  });
});

describe("database admission saturation", () => {
  it("refuses upgrades with 503 and Retry-After while the feeds' admission is saturated", async () => {
    const overload = { saturated: true };
    const limiter = observedLimiter();
    const h = await startGateway({ isOverloaded: () => overload.saturated, limiter });
    expect(await refusal(connect(h.url("?matchId=demo")))).toEqual({ status: 503, retryAfter: "5" });
    expect(h.gateway.stats().connections).toBe(0);
    expect(limiterIsEmpty(limiter)).toBe(true); // refused before taking any connection slot
    overload.saturated = false;
    await subscribed(h);
  });

  it("checks live availability first (503 without Retry-After)", async () => {
    const h = await startGateway({ isOverloaded: () => true });
    h.live.available = false;
    expect(await refusal(connect(h.url("?matchId=demo")))).toEqual({ status: 503, retryAfter: undefined });
  });

  it("does not affect connections that are already open", async () => {
    const overload = { saturated: false };
    const h = await startGateway({ isOverloaded: () => overload.saturated });
    const { ws, subscription } = await subscribed(h);
    overload.saturated = true;
    await subscription.params.sink.send(JSON.stringify({ type: "ball", seq: 1 }));
    expect(ws.readyState).toBe(WebSocket.OPEN);
    expect(h.gateway.stats().subscribed).toBe(1);
  });
});

describe("database pool exhaustion", () => {
  const poolTimeout = () =>
    new Prisma.PrismaClientKnownRequestError("Timed out fetching a new connection from the connection pool.", {
      code: "P2024",
      clientVersion: "6.19.3",
      meta: { connection_limit: 10, timeout: 10 },
    });

  it("closes with 1013 \"server busy\" when an optional token's lookup finds the pool exhausted", async () => {
    const h = await startGateway({ authenticate: async () => { throw poolTimeout(); } });
    const { ws, subscription } = await subscribed(h);
    const done = closed(ws);
    ws.send(auth("fan"));
    expect(await done).toEqual({ code: CLOSE_CODES.TRY_AGAIN_LATER, reason: "server busy" });
    await waitUntil(() => subscription.unsubscribe.mock.calls.length === 1, "unsubscribe");
  });

  it("still closes with 1011 for other database failures during authentication", async () => {
    const expired = new Prisma.PrismaClientKnownRequestError("Transaction API error: Transaction already closed", {
      code: "P2028",
      clientVersion: "6.19.3",
      meta: { error: "Transaction already closed: the transaction expired." },
    });
    const h = await startGateway({ authenticate: async () => { throw expired; } });
    const { ws } = await subscribed(h);
    const done = closed(ws);
    ws.send(auth("fan"));
    expect((await done).code).toBe(CLOSE_CODES.INTERNAL_ERROR);
  });

  it("closes a subscriber the feed shed as overloaded with 1013 \"server busy\"", async () => {
    const h = await startGateway();
    const { ws, subscription } = await subscribed(h);
    const done = closed(ws);
    subscription.params.sink.close("overloaded");
    expect(await done).toEqual({ code: CLOSE_CODES.TRY_AGAIN_LATER, reason: "server busy" });
  });
});
