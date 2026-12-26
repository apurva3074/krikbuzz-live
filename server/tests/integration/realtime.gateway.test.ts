import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import jwt from "jsonwebtoken";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { createApp } from "../../src/app.js";
import { env } from "../../src/config/env.js";
import { JWT_AUDIENCE, JWT_ISSUER, signAccessToken } from "../../src/lib/jwt.js";
import { hashPassword } from "../../src/lib/password.js";
import { createFeedManager, type FeedManager } from "../../src/modules/realtime/realtime.feed.js";
import { attachRealtimeGateway, CLOSE_CODES, type Gateway } from "../../src/modules/realtime/realtime.gateway.js";
import { type BallNotificationListener, startBallNotificationListener } from "../../src/modules/realtime/realtime.listener.js";
import { createSimulatorRepository } from "../../src/modules/simulator/simulator.repository.js";
import { prisma, resetDatabase } from "../support/db.js";
import { directTestUrl } from "../support/direct-test-url.js";
import { seedHistory } from "../support/seed-history.js";
import { simulateMatch } from "../support/simulated-match.js";

/**
 * The gateway end to end on the dedicated TEST database (guarded): the real
 * app on a real HTTP server, real JWTs and users, the real listener, feeds
 * and repository, and balls persisted through persistDelivery.
 */
vi.setConfig({ testTimeout: 90_000 });

const MATCH_ID = "ws-it";
const MATCH = simulateMatch({ matchId: MATCH_ID, seed: 17, deliveries: 40 });
const repo = createSimulatorRepository(prisma);

let server: Server;
let gateway: Gateway;
let feeds: FeedManager;
let listener: BallNotificationListener;
let baseUrl: string;
let fanToken: string;
let adminToken: string;
let fanId: string;
let persisted = 0;
const clients: WebSocket[] = [];

async function createUser(email: string, role: "FAN" | "ADMIN") {
  return prisma.user.create({ data: { name: "WS", email, passwordHash: await hashPassword("StrongPassword123"), role } });
}

async function persistNext(): Promise<number> {
  const seq = persisted + 1;
  await repo.persistDelivery({ matchId: MATCH_ID, expectedLastSeq: persisted, delivery: MATCH.deliveries[seq - 1]!, nextState: MATCH.before[seq]! });
  persisted = seq;
  return seq;
}

interface Client {
  ws: WebSocket;
  received: { type: string; seq?: number; [key: string]: unknown }[];
  closed: Promise<{ code: number; reason: string }>;
}

async function connect(query: string, token: string | null): Promise<Client> {
  const ws = new WebSocket(`${baseUrl}/ws${query}`);
  ws.on("error", () => {});
  clients.push(ws);
  const received: Client["received"] = [];
  ws.on("message", (data) => received.push(JSON.parse(data.toString())));
  const closed = new Promise<{ code: number; reason: string }>((resolve) =>
    ws.once("close", (code, reason) => resolve({ code, reason: reason.toString() })),
  );
  await new Promise<void>((resolve, reject) => {
    ws.once("open", () => resolve());
    ws.once("unexpected-response", (_req, res) => reject(new Error(`HTTP ${res.statusCode}`)));
  });
  if (token !== null) ws.send(JSON.stringify({ type: "auth", token }));
  return { ws, received, closed };
}

async function waitUntil(predicate: () => boolean, what: string, timeoutMs = 20_000): Promise<void> {
  const startedAt = Date.now();
  while (!predicate()) {
    if (Date.now() - startedAt > timeoutMs) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

const balls = (client: Client) => client.received.filter((m) => m.type === "ball").map((m) => m.seq!);
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

beforeEach(async () => {
  await resetDatabase();
  persisted = 0;
  await repo.createMatchWithState({ matchId: MATCH_ID, name: "WS IT" });
  const fan = await createUser("fan@example.com", "FAN");
  const admin = await createUser("admin@example.com", "ADMIN");
  fanId = fan.id;
  fanToken = signAccessToken(fan.id);
  adminToken = signAccessToken(admin.id);

  server = createServer(createApp());
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `ws://127.0.0.1:${(server.address() as AddressInfo).port}`;
  feeds = createFeedManager({ store: repo, log: () => {} });
  listener = startBallNotificationListener({
    connectionString: directTestUrl(),
    name: "gateway-it",
    onNotification: (n) => feeds.onNotification(n),
    onConnected: (e) => feeds.onListenerConnected(e),
    log: () => {},
  });
  expect(await listener.ready).toBe(true);
  gateway = attachRealtimeGateway({ server, feeds, isLiveAvailable: () => listener.isListening, log: () => {} });
});

afterEach(async () => {
  for (const ws of clients.splice(0)) ws.terminate();
  await gateway.close();
  await listener.stop();
  await feeds.stop();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

afterAll(async () => {
  await resetDatabase();
  await prisma.$disconnect();
});

describe("WebSocket gateway with PostgreSQL", () => {
  it("sends a fresh FAN connection ready, then each persisted ball once, in order", async () => {
    for (let i = 0; i < 3; i += 1) await persistNext();
    const client = await connect(`?matchId=${MATCH_ID}`, fanToken);
    await waitUntil(() => client.received.length === 1, "ready");
    expect(client.received[0]).toMatchObject({ type: "ready", matchId: MATCH_ID, lastSeq: 3 });

    for (let i = 0; i < 4; i += 1) await persistNext();
    await waitUntil(() => balls(client).length === 4, "four live balls");
    expect(balls(client)).toEqual([4, 5, 6, 7]);
    expect(client.received.filter((m) => m.type === "ready")).toHaveLength(1);
    const ball = client.received.find((m) => m.seq === 4)!;
    expect(Object.keys(ball)).toContain("runsAfter");
    expect(ball).not.toHaveProperty("id");
  });

  it("replays missed balls and resumed to a reconnecting client, then continues live without duplicates", async () => {
    for (let i = 0; i < 10; i += 1) await persistNext();
    const client = await connect(`?matchId=${MATCH_ID}&since=6`, fanToken);
    await waitUntil(() => client.received.some((m) => m.type === "resumed"), "resumed");
    expect(client.received).toEqual([
      ...range(7, 10).map((seq) => expect.objectContaining({ type: "ball", seq })),
      { type: "resumed", matchId: MATCH_ID, requestedSince: 6, replayedThroughSeq: 10 },
    ]);

    for (let i = 0; i < 3; i += 1) await persistNext();
    await waitUntil(() => balls(client).length === 7, "live balls after resumed");
    expect(balls(client)).toEqual(range(7, 13));
  });

  it("closes an unknown match with 4404", async () => {
    const client = await connect("?matchId=no-such-match", fanToken);
    expect((await client.closed).code).toBe(CLOSE_CODES.MATCH_NOT_FOUND);
  });

  it("closes a cursor ahead of the history with 4409", async () => {
    await persistNext();
    const client = await connect(`?matchId=${MATCH_ID}&since=50`, fanToken);
    expect((await client.closed).code).toBe(CLOSE_CODES.INVALID_CURSOR);
  });

  it("rejects an ADMIN with 4403", async () => {
    const client = await connect(`?matchId=${MATCH_ID}`, adminToken);
    expect((await client.closed).code).toBe(CLOSE_CODES.FORBIDDEN);
    expect(client.received).toEqual([]);
  });

  it.each<[string, () => string]>([
    ["an invalid token", () => "not-a-jwt"],
    ["a token for a deleted user", () => signAccessToken("00000000-0000-4000-8000-000000000000")],
    [
      "an expired token",
      () => jwt.sign({}, env.JWT_SECRET, { algorithm: "HS256", issuer: JWT_ISSUER, audience: JWT_AUDIENCE, subject: fanId, expiresIn: -10 }),
    ],
  ])("rejects %s with 4401", async (_label, token) => {
    const client = await connect(`?matchId=${MATCH_ID}`, token());
    expect((await client.closed).code).toBe(CLOSE_CODES.UNAUTHENTICATED);
    expect(client.received).toEqual([]);
  });

  it("closes a FAN's 6th connection with 4429 and accepts another FAN, then the same FAN once a slot is free", async () => {
    const own: Client[] = [];
    for (let i = 0; i < 5; i += 1) own.push(await connect(`?matchId=${MATCH_ID}`, fanToken));
    await waitUntil(() => own.every((client) => client.received.length === 1), "five ready");

    const sixth = await connect(`?matchId=${MATCH_ID}`, fanToken);
    expect(await sixth.closed).toEqual({ code: CLOSE_CODES.TOO_MANY_CONNECTIONS, reason: "too many connections" });
    expect(sixth.received).toEqual([]);

    const otherFan = await createUser("fan2@example.com", "FAN");
    const other = await connect(`?matchId=${MATCH_ID}`, signAccessToken(otherFan.id));
    await waitUntil(() => other.received.length === 1, "the other FAN's ready");
    expect(other.received[0]).toMatchObject({ type: "ready" });

    own[0]!.ws.close();
    await own[0]!.closed;
    await waitUntil(() => gateway.stats().connections === 5, "the closed connection's cleanup");
    const again = await connect(`?matchId=${MATCH_ID}`, fanToken);
    await waitUntil(() => again.received.length === 1, "ready after a slot was freed");
    expect(again.received[0]).toMatchObject({ type: "ready" });
  });

  it("over the replay limit sends the snapshot with resumeRejected, within it the full replay, then live balls", async () => {
    const LONG_ID = "ws-replay-it";
    const LONG = simulateMatch({ matchId: LONG_ID, seed: 29, deliveries: 1_005 });
    await seedHistory(LONG, 1_001);

    const tooFar = await connect(`?matchId=${LONG_ID}&since=0`, fanToken); // 1001 behind
    await waitUntil(() => tooFar.received.length === 1, "ready");
    expect(tooFar.received[0]).toMatchObject({
      type: "ready",
      matchId: LONG_ID,
      lastSeq: 1_001,
      resumeRejected: { requestedSince: 0, reason: "replay_too_large" },
    });

    const within = await connect(`?matchId=${LONG_ID}&since=1`, fanToken); // 1000 behind
    await waitUntil(() => within.received.some((m) => m.type === "resumed"), "resumed", 60_000);
    expect(balls(within)).toEqual(range(2, 1_001));
    expect(within.received.at(-1)).toEqual({ type: "resumed", matchId: LONG_ID, requestedSince: 1, replayedThroughSeq: 1_001 });

    await repo.persistDelivery({ matchId: LONG_ID, expectedLastSeq: 1_001, delivery: LONG.deliveries[1_001]!, nextState: LONG.before[1_002]! });
    await waitUntil(() => balls(tooFar).length === 1 && balls(within).length === 1_001, "the live ball on both");
    expect(balls(tooFar)).toEqual([1_002]);
    expect(balls(within).at(-1)).toBe(1_002);
  });

  it("refuses upgrades with 503 while the listener is down", async () => {
    await listener.stop();
    await expect(connect(`?matchId=${MATCH_ID}`, fanToken)).rejects.toThrow("HTTP 503");
  });

  it("keeps HTTP routes working on the same server", async () => {
    const res = await fetch(`${baseUrl.replace("ws:", "http:")}/api/health`);
    expect(res.status).toBe(200);
  });

  it("closes every client with 1001 on shutdown and unsubscribes it from its feed", async () => {
    const a = await connect(`?matchId=${MATCH_ID}`, fanToken);
    const b = await connect(`?matchId=${MATCH_ID}`, fanToken);
    await waitUntil(() => a.received.length === 1 && b.received.length === 1, "both ready");
    expect(feeds.stats()[0]!.subscribers).toBe(2);

    await gateway.close();
    expect((await a.closed).code).toBe(CLOSE_CODES.GOING_AWAY);
    expect((await b.closed).code).toBe(CLOSE_CODES.GOING_AWAY);
    expect(feeds.stats()).toEqual([]);
    expect(gateway.stats()).toEqual({ connections: 0, pendingUpgrades: 0, unauthenticated: 0, subscribed: 0, timers: 0 });
  });
});
