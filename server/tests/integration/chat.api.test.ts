import request from "supertest";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../../src/app.js";
import { ChatSendQueue } from "../../src/modules/chat/chat.queue.js";
import { ChatRateLimiter } from "../../src/modules/chat/chat.rate-limit.js";
import { prisma, resetDatabase } from "../support/db.js";
import { createUser, type TestUser } from "../support/prediction-fixtures.js";

/** Match chat REST API against the dedicated TEST database (guarded). */
vi.setConfig({ testTimeout: 60_000 });

const MATCH = "chat-api";
const PATH = `/api/matches/${MATCH}/chat`;
/** Generous limits, for tests that are not about rate limiting. */
const relaxed = () => createApp({ chat: { rateLimiter: new ChatRateLimiter([{ max: 10_000, windowMs: 1_000 }]) } });

let asha: TestUser;
let ben: TestUser;

beforeEach(async () => {
  await resetDatabase();
  asha = await createUser("Asha");
  ben = await createUser("Ben");
  await prisma.match.create({ data: { id: MATCH, name: "Chat match", status: "LIVE" } });
});

afterAll(async () => {
  await resetDatabase();
  await prisma.$disconnect();
});

const send = (app: ReturnType<typeof createApp>, user: TestUser | null, body: object, path = PATH) => {
  const req = request(app).post(path);
  if (user) req.set("Authorization", user.auth);
  return req.send(body);
};

describe("POST /api/matches/:id/chat", () => {
  it("201: stores the message as the authenticated user (a client userId or name is ignored), seq 1", async () => {
    const res = await send(createApp(), asha, { text: "  Great shot!  ", userId: ben.id, name: "Admin", seq: 99 });
    expect(res.status).toBe(201);
    expect(res.body.message).toEqual({
      id: expect.any(String),
      matchId: MATCH,
      seq: 1,
      text: "Great shot!",
      createdAt: expect.stringMatching(/Z$/),
      user: { id: asha.id, name: "Asha" },
    });
    const row = await prisma.chatMessage.findUniqueOrThrow({ where: { id: res.body.message.id } });
    expect(row).toMatchObject({ userId: asha.id, matchId: MATCH, seq: 1, text: "Great shot!", isModerated: false });
    expect(JSON.stringify(res.body)).not.toMatch(/email|role|password|isModerated|isApproved/);
  });

  it("401 without a valid token; nothing stored", async () => {
    expect((await send(createApp(), null, { text: "hello" })).status).toBe(401);
    const tampered = await request(createApp()).post(PATH).set("Authorization", `${asha.auth}x`).send({ text: "hello" });
    expect(tampered.status).toBe(401);
    expect(await prisma.chatMessage.count()).toBe(0);
  });

  it.each([
    ["empty", { text: "   " }],
    ["too long", { text: "a".repeat(501) }],
    ["control characters", { text: "a\u0000b" }],
    ["too many line breaks", { text: "1\n2\n3\n4\n5\n6\n7" }],
    ["no text", {}],
  ])("400 for %s", async (_label, body) => {
    const res = await send(createApp(), asha, body);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("VALIDATION_ERROR");
  });

  it("404 for an unknown match, 409 MATCH_NOT_LIVE while not LIVE", async () => {
    expect((await send(createApp(), asha, { text: "hi" }, "/api/matches/nope/chat")).status).toBe(404);
    for (const status of ["UPCOMING", "COMPLETED"] as const) {
      await prisma.match.update({ where: { id: MATCH }, data: { status } });
      const res = await send(createApp(), asha, { text: `hi ${status}` });
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe("MATCH_NOT_LIVE");
    }
    expect(await prisma.chatMessage.count()).toBe(0);
  });

  it("409 DUPLICATE_MESSAGE for the same user's identical text within 30 s; others are fine", async () => {
    const app = createApp();
    expect((await send(app, asha, { text: "Six!" })).status).toBe(201);
    const again = await send(app, asha, { text: "  Six!" });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe("DUPLICATE_MESSAGE");
    expect((await send(app, asha, { text: "Six!!" })).status).toBe(201);
    expect((await send(app, ben, { text: "Six!" })).status).toBe(201);
    expect(await prisma.chatMessage.count()).toBe(3);
  });

  it("allows the same text again after 30 s", async () => {
    await prisma.chatMessage.create({
      data: { matchId: MATCH, userId: asha.id, seq: 1, text: "Four!", createdAt: new Date(Date.now() - 31_000) },
    });
    const res = await send(createApp(), asha, { text: "Four!" });
    expect(res.status).toBe(201);
    expect(res.body.message.seq).toBe(2);
  });

  it("concurrent identical sends by one user store exactly one", async () => {
    const app = relaxed();
    const results = await Promise.all(Array.from({ length: 5 }, () => send(app, asha, { text: "Same" })));
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409, 409, 409]);
    expect(await prisma.chatMessage.count()).toBe(1);
  });

  it("429 with Retry-After on the 6th message within 10 s (5 per 10 s)", async () => {
    const app = createApp();
    for (let i = 1; i <= 5; i += 1) expect((await send(app, asha, { text: `message ${i}` })).status).toBe(201);
    const limited = await send(app, asha, { text: "message 6" });
    expect(limited.status).toBe(429);
    expect(limited.body.error.code).toBe("TOO_MANY_REQUESTS");
    expect(Number(limited.headers["retry-after"])).toBeGreaterThan(0);
    expect((await send(app, ben, { text: "message 6" })).status).toBe(201); // per user
  });

  it("concurrent sends get gap-free, unique seqs 1..N", async () => {
    const app = relaxed();
    const users = [asha, ben, await createUser("Cara")];
    const results = await Promise.all(
      Array.from({ length: 15 }, (_, i) => send(app, users[i % 3]!, { text: `burst ${i}` })),
    );
    const failures = results.filter((r) => r.status !== 201).map((r) => `${r.status} ${r.body?.error?.code ?? ""}`);
    expect(failures, "non-201 responses").toEqual([]);
    const seqs = results.map((r) => r.body.message.seq as number).sort((a, b) => a - b);
    expect(seqs).toEqual(Array.from({ length: 15 }, (_, i) => i + 1));
    const rows = await prisma.chatMessage.findMany({ where: { matchId: MATCH }, orderBy: { seq: "asc" } });
    expect(rows.map((r) => r.seq)).toEqual(seqs);
  });

  it("numbers each match separately and never touches ball sequencing", async () => {
    await prisma.match.create({ data: { id: "chat-other", name: "Other", status: "LIVE" } });
    const app = relaxed();
    await send(app, asha, { text: "a" });
    await send(app, asha, { text: "b" });
    const other = await send(app, asha, { text: "c" }, "/api/matches/chat-other/chat");
    expect(other.body.message.seq).toBe(1);
    expect(await prisma.ball.count()).toBe(0);
  });
});

describe("GET /api/matches/:id/chat", () => {
  async function sendMany(count: number) {
    const app = relaxed();
    for (let i = 1; i <= count; i += 1) {
      const res = await send(app, i % 2 ? asha : ben, { text: `m${i}` });
      expect(res.status, `send m${i}: ${res.status} ${res.body?.error?.code ?? ""}`).toBe(201);
    }
  }
  const seqsOf = (res: request.Response) => res.body.messages.map((m: { seq: number }) => m.seq);

  it("is public and returns the latest page ascending, with hasMore", async () => {
    await sendMany(7);
    const res = await request(createApp()).get(`${PATH}?limit=3`);
    expect(res.status).toBe(200);
    expect(seqsOf(res)).toEqual([5, 6, 7]);
    expect(res.body.hasMore).toBe(true);
    expect(res.body.messages[0]).toEqual({
      id: expect.any(String),
      matchId: MATCH,
      seq: 5,
      text: "m5",
      createdAt: expect.any(String),
      user: { id: asha.id, name: "Asha" },
    });
    expect(JSON.stringify(res.body)).not.toMatch(/email|password|role/);
  });

  it("pages backwards with before and forwards with after", async () => {
    await sendMany(7);
    const app = createApp();
    const older = await request(app).get(`${PATH}?before=5&limit=3`);
    expect([seqsOf(older), older.body.hasMore]).toEqual([[2, 3, 4], true]);
    const oldest = await request(app).get(`${PATH}?before=2&limit=3`);
    expect([seqsOf(oldest), oldest.body.hasMore]).toEqual([[1], false]);
    const newer = await request(app).get(`${PATH}?after=4&limit=2`);
    expect([seqsOf(newer), newer.body.hasMore]).toEqual([[5, 6], true]);
    const rest = await request(app).get(`${PATH}?after=6`);
    expect([seqsOf(rest), rest.body.hasMore]).toEqual([[7], false]);
    const none = await request(app).get(`${PATH}?after=7`);
    expect([seqsOf(none), none.body.hasMore]).toEqual([[], false]);
  });

  it("hides moderated-and-rejected messages; approved ones stay visible", async () => {
    await sendMany(4);
    await prisma.chatMessage.updateMany({ where: { matchId: MATCH, seq: 2 }, data: { isModerated: true, isApproved: false } });
    await prisma.chatMessage.updateMany({ where: { matchId: MATCH, seq: 3 }, data: { isModerated: true, isApproved: true } });
    const res = await request(createApp()).get(PATH);
    expect(seqsOf(res)).toEqual([1, 3, 4]);
    const after = await request(createApp()).get(`${PATH}?after=1`);
    expect(seqsOf(after)).toEqual([3, 4]);
  });

  it("400 for invalid cursors, 404 for an unknown match, [] for a match without messages", async () => {
    const app = createApp();
    expect((await request(app).get(`${PATH}?before=3&after=1`)).status).toBe(400);
    expect((await request(app).get(`${PATH}?limit=101`)).status).toBe(400);
    expect((await request(app).get(`${PATH}?after=-1`)).status).toBe(400);
    expect((await request(app).get("/api/matches/nope/chat")).status).toBe(404);
    expect((await request(app).get(PATH)).body).toEqual({ messages: [], hasMore: false });
  });
});

describe("send queue and pool protection", () => {
  it("503 with Retry-After when the match's queue is full; refused sends store nothing and do not count against the user", async () => {
    const app = createApp({
      chat: { rateLimiter: new ChatRateLimiter([{ max: 3, windowMs: 60_000 }]), queue: new ChatSendQueue({ maxPendingPerMatch: 1 }) },
    });
    const results = await Promise.all([send(app, asha, { text: "first" }), send(app, ben, { text: "second" }), send(app, asha, { text: "third" })]);
    const busy = results.filter((r) => r.status === 503);
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(busy).toHaveLength(2);
    for (const r of busy) {
      expect(r.body.error.code).toBe("SERVICE_UNAVAILABLE");
      expect(r.headers["retry-after"]).toBe("5");
    }
    expect(await prisma.chatMessage.count()).toBe(1);
    // asha's refused send did not use up her limit of 3: two more succeed.
    expect((await send(app, asha, { text: "fourth" })).status).toBe(201);
    expect((await send(app, asha, { text: "fifth" })).status).toBe(201);
  });

  it("a burst of 40 concurrent sends to one match all succeed, gap-free, while other API calls stay responsive", async () => {
    const app = relaxed();
    const users = [asha, ben, await createUser("Cara"), await createUser("Dev")];
    const burst = Promise.all(Array.from({ length: 40 }, (_, i) => send(app, users[i % 4]!, { text: `burst ${i}` })));
    // While the burst is queued: other main-pool work completes promptly (it is not starved of connections).
    const started = Date.now();
    const [history, matches, leaderboard] = await Promise.all([
      request(app).get(`${PATH}?limit=5`),
      request(app).get("/api/matches"),
      request(app).get(`/api/matches/${MATCH}/leaderboard`),
    ]);
    const elapsed = Date.now() - started;
    expect([history.status, matches.status, leaderboard.status]).toEqual([200, 200, 200]);
    expect(elapsed).toBeLessThan(10_000);
    const results = await burst;
    const failures = results.filter((r) => r.status !== 201).map((r) => `${r.status} ${r.body?.error?.code ?? ""}`);
    expect(failures, "non-201 responses").toEqual([]);
    expect(results.map((r) => r.body.message.seq as number).sort((a, b) => a - b)).toEqual(Array.from({ length: 40 }, (_, i) => i + 1));
  });

  it("sends to different matches are not held up behind each other", async () => {
    await prisma.match.create({ data: { id: "chat-second", name: "Second", status: "LIVE" } });
    const app = relaxed();
    const both = await Promise.all([
      ...Array.from({ length: 10 }, (_, i) => send(app, asha, { text: `a${i}` })),
      ...Array.from({ length: 10 }, (_, i) => send(app, ben, { text: `b${i}` }, "/api/matches/chat-second/chat")),
    ]);
    expect(both.every((r) => r.status === 201)).toBe(true);
    for (const matchId of [MATCH, "chat-second"]) {
      const rows = await prisma.chatMessage.findMany({ where: { matchId }, orderBy: { seq: "asc" } });
      expect(rows.map((r) => r.seq)).toEqual(Array.from({ length: 10 }, (_, i) => i + 1));
    }
  });
});
