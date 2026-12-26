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
import { createPlayerDirectory } from "../../src/modules/teams/players.directory.js";
import { DEMO_TEAMS } from "../../src/modules/teams/teams.demo.js";
import { prisma, resetDatabase } from "../support/db.js";
import { directTestUrl } from "../support/direct-test-url.js";
import { seedHistory } from "../support/seed-history.js";
import { simulateMatch } from "../support/simulated-match.js";

/**
 * The PUBLIC gateway end to end on the dedicated TEST database (guarded): the
 * real app on a real HTTP server, the real listener, feeds and repository,
 * and balls persisted through persistDelivery. Clients connect anonymously
 * unless a test sends the optional token (real JWTs and users).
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

async function connect(query: string, token: string | null = null, options: WebSocket.ClientOptions = {}): Promise<Client> {
  const ws = new WebSocket(`${baseUrl}/ws${query}`, options);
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
  feeds = createFeedManager({ store: repo, players: createPlayerDirectory(prisma), log: () => {} });
  listener = startBallNotificationListener({
    connectionString: directTestUrl(),
    name: "gateway-it",
    onNotification: (n) => feeds.onNotification(n),
    onConnected: (e) => feeds.onListenerConnected(e),
    log: () => {},
  });
  expect(await listener.ready).toBe(true);
  gateway = attachRealtimeGateway({
    server,
    feeds,
    isLiveAvailable: () => listener.isListening,
    allowedOrigins: ["https://app.example.com"],
    log: () => {},
  });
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

describe("public WebSocket gateway with PostgreSQL", () => {
  it("sends an anonymous fresh connection ready, then each persisted ball once, in order", async () => {
    for (let i = 0; i < 3; i += 1) await persistNext();
    const client = await connect(`?matchId=${MATCH_ID}`); // no token, no message
    await waitUntil(() => client.received.length === 1, "ready");
    expect(client.received[0]).toMatchObject({ type: "ready", matchId: MATCH_ID, lastSeq: 3 });

    for (let i = 0; i < 4; i += 1) await persistNext();
    await waitUntil(() => balls(client).length === 4, "four live balls");
    expect(balls(client)).toEqual([4, 5, 6, 7]);
    expect(client.received.filter((m) => m.type === "ready")).toHaveLength(1);
    const ball = client.received.find((m) => m.seq === 4)!;
    expect(Object.keys(ball)).toContain("runsAfter");
    expect(Number.isInteger(ball.seq)).toBe(true);
    expect(ball).not.toHaveProperty("id");
  });

  it("replays missed balls and resumed to an anonymous reconnect, then continues live without duplicates", async () => {
    for (let i = 0; i < 10; i += 1) await persistNext();
    const client = await connect(`?matchId=${MATCH_ID}&since=6`);
    await waitUntil(() => client.received.some((m) => m.type === "resumed"), "resumed");
    expect(client.received).toEqual([
      ...range(7, 10).map((seq) => expect.objectContaining({ type: "ball", seq })),
      { type: "resumed", matchId: MATCH_ID, requestedSince: 6, replayedThroughSeq: 10 },
    ]);

    for (let i = 0; i < 3; i += 1) await persistNext();
    await waitUntil(() => balls(client).length === 7, "live balls after resumed");
    expect(balls(client)).toEqual(range(7, 13));
  });

  it("names striker, non-striker, bowler and the dismissed player in replayed and live balls alike", async () => {
    const NAME = new Map(DEMO_TEAMS.flatMap((t) => t.players.map((p) => [p.id, p.name] as const)));
    const named = (m: Client["received"][number]) =>
      m.strikerName === NAME.get(m.strikerId as string) &&
      m.nonStrikerName === NAME.get(m.nonStrikerId as string) &&
      m.bowlerName === NAME.get(m.bowlerId as string) &&
      m.playerOutName === (m.playerOutId === null ? null : NAME.get(m.playerOutId as string));
    for (let i = 0; i < 25; i += 1) await persistNext();
    const client = await connect(`?matchId=${MATCH_ID}&since=0`);
    await waitUntil(() => client.received.some((m) => m.type === "resumed"), "resumed");
    for (let i = 0; i < 10; i += 1) await persistNext();
    await waitUntil(() => balls(client).length === 35, "ten live balls");

    const all = client.received.filter((m) => m.type === "ball");
    const resumedAt = client.received.findIndex((m) => m.type === "resumed");
    const replayed = client.received.slice(0, resumedAt);
    const live = client.received.slice(resumedAt + 1);
    expect(replayed).toHaveLength(25);
    expect(live).toHaveLength(10);
    expect(all.every(named)).toBe(true);
    expect(Object.keys(live[0]!).sort()).toEqual(Object.keys(replayed[0]!).sort());
    expect(all.some((m) => m.playerOutId !== null)).toBe(MATCH.deliveries.slice(0, 35).some((d) => d.playerOutId !== null));
  });

  it("closes an unknown match with 4404", async () => {
    const client = await connect("?matchId=no-such-match");
    expect((await client.closed).code).toBe(CLOSE_CODES.MATCH_NOT_FOUND);
  });

  it("closes a cursor ahead of the history with 4409", async () => {
    await persistNext();
    const client = await connect(`?matchId=${MATCH_ID}&since=50`);
    expect((await client.closed).code).toBe(CLOSE_CODES.INVALID_CURSOR);
  });

  it.each([
    ["FAN", () => fanToken],
    ["ADMIN", () => adminToken],
  ])("accepts a valid optional %s token and keeps delivering", async (_role, token) => {
    await persistNext();
    const client = await connect(`?matchId=${MATCH_ID}`, token());
    await waitUntil(() => gateway.stats().authenticated === 1, "the token to be verified");
    await persistNext();
    await waitUntil(() => balls(client).length === 1, "a live ball");
    expect(client.received[0]).toMatchObject({ type: "ready", lastSeq: 1 });
    expect(balls(client)).toEqual([2]);
  });

  it.each<[string, () => string]>([
    ["an invalid token", () => "not-a-jwt"],
    ["a token for a deleted user", () => signAccessToken("00000000-0000-4000-8000-000000000000")],
    [
      "an expired token",
      () => jwt.sign({}, env.JWT_SECRET, { algorithm: "HS256", issuer: JWT_ISSUER, audience: JWT_AUDIENCE, subject: fanId, expiresIn: -10 }),
    ],
  ])("closes a connection that sends %s with 4401", async (_label, token) => {
    const client = await connect(`?matchId=${MATCH_ID}`, token());
    expect((await client.closed).code).toBe(CLOSE_CODES.UNAUTHENTICATED);
  });

  it("limits connections per token user (4429) but never anonymous ones", async () => {
    const own: Client[] = [];
    for (let i = 0; i < 5; i += 1) own.push(await connect(`?matchId=${MATCH_ID}`, fanToken));
    await waitUntil(() => gateway.stats().authenticated === 5, "five verified tokens");

    const sixth = await connect(`?matchId=${MATCH_ID}`, fanToken);
    expect(await sixth.closed).toEqual({ code: CLOSE_CODES.TOO_MANY_CONNECTIONS, reason: "too many connections" });

    const anonymous = await Promise.all(Array.from({ length: 6 }, () => connect(`?matchId=${MATCH_ID}`)));
    await waitUntil(() => anonymous.every((client) => client.received.length === 1), "six anonymous ready");
  });

  it("replays every ball beyond the previous 1000-ball threshold, without a snapshot fallback, then live balls", async () => {
    const LONG_ID = "ws-replay-it";
    const LONG = simulateMatch({ matchId: LONG_ID, seed: 29, deliveries: 1_205 });
    await seedHistory(LONG, 1_201);

    const far = await connect(`?matchId=${LONG_ID}&since=0`); // 1201 behind
    await waitUntil(() => far.received.some((m) => m.type === "resumed"), "resumed", 60_000);
    expect(far.received.filter((m) => m.type === "ready")).toHaveLength(0);
    expect(balls(far)).toEqual(range(1, 1_201));
    expect(far.received.at(-1)).toEqual({ type: "resumed", matchId: LONG_ID, requestedSince: 0, replayedThroughSeq: 1_201 });

    await repo.persistDelivery({ matchId: LONG_ID, expectedLastSeq: 1_201, delivery: LONG.deliveries[1_201]!, nextState: LONG.before[1_202]! });
    await waitUntil(() => balls(far).length === 1_202, "the live ball");
    expect(balls(far).at(-1)).toBe(1_202);
  });

  it("accepts requests without Origin and from configured origins, and refuses other browser origins with 403", async () => {
    await connect(`?matchId=${MATCH_ID}`);
    await connect(`?matchId=${MATCH_ID}`, null, { origin: "https://app.example.com" });
    await expect(connect(`?matchId=${MATCH_ID}`, null, { origin: "https://evil.example.com" })).rejects.toThrow("HTTP 403");
    await expect(connect(`?matchId=${MATCH_ID}`, null, { origin: "http://localhost:5173" })).rejects.toThrow("HTTP 403"); // localhost not allowed here
  });

  it("refuses upgrades with 503 while the listener is down", async () => {
    await listener.stop();
    await expect(connect(`?matchId=${MATCH_ID}`)).rejects.toThrow("HTTP 503");
  });

  it("keeps HTTP routes working on the same server", async () => {
    const res = await fetch(`${baseUrl.replace("ws:", "http:")}/api/health`);
    expect(res.status).toBe(200);
  });

  it("closes every client with 1001 on shutdown and unsubscribes it from its feed", async () => {
    const a = await connect(`?matchId=${MATCH_ID}`);
    const b = await connect(`?matchId=${MATCH_ID}`, fanToken);
    await waitUntil(() => a.received.length === 1 && b.received.length === 1, "both ready");
    expect(feeds.stats()[0]!.subscribers).toBe(2);

    await gateway.close();
    expect((await a.closed).code).toBe(CLOSE_CODES.GOING_AWAY);
    expect((await b.closed).code).toBe(CLOSE_CODES.GOING_AWAY);
    expect(feeds.stats()).toEqual([]);
    expect(gateway.stats()).toEqual({ connections: 0, pendingUpgrades: 0, unauthenticated: 0, authenticated: 0, subscribed: 0, timers: 0 });
  });
});
