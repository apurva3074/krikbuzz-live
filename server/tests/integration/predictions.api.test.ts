import jwt from "jsonwebtoken";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../../src/app.js";
import { env } from "../../src/config/env.js";
import { JWT_AUDIENCE, JWT_ISSUER } from "../../src/lib/jwt.js";
import { pointsFor } from "../../src/modules/predictions/predictions.scoring.js";
import { prisma, resetDatabase } from "../support/db.js";
import { createUser, matchFixture, predictionRows, type TestUser } from "../support/prediction-fixtures.js";

/**
 * POST /api/matches/:id/predictions, GET .../predictions/me and
 * GET .../leaderboard against the dedicated TEST database (guarded).
 */
vi.setConfig({ testTimeout: 60_000 });

const app = createApp();
const fixture = matchFixture({ matchId: "pred-api", seed: 7, innings: 2 });
const MATCH = fixture.matchId;
const PATH = `/api/matches/${MATCH}/predictions`;
const FIRST_INNINGS_BALLS = fixture.match.inningsEnds[0]! + 1;

let asha: TestUser;
let ben: TestUser;

beforeEach(async () => {
  await resetDatabase();
  asha = await createUser("Asha");
  ben = await createUser("Ben");
});

afterAll(async () => {
  await resetDatabase();
  await prisma.$disconnect();
});

const submit = (user: TestUser | null, body: unknown, path = PATH) => {
  const req = request(app).post(path);
  if (user !== null) req.set("Authorization", user.auth);
  return req.send(body as object);
};

describe("POST /api/matches/:id/predictions — success", () => {
  it("201: saves the prediction with the server's loop, ignoring a client loopNo", async () => {
    await fixture.seed(0);
    const res = await submit(asha, { innings: 1, over: 0, bucket: "6-10", loopNo: 99, points: 10, status: "SETTLED" });

    expect(res.status).toBe(201);
    expect(res.body.prediction).toMatchObject({
      matchId: MATCH,
      loopNo: 1,
      innings: 1,
      over: 0,
      bucket: "6-10",
      status: "PENDING",
      points: 0,
      actualRuns: null,
      settledAt: null,
    });
    expect(Object.keys(res.body.prediction).sort()).toEqual(
      ["actualRuns", "bucket", "createdAt", "id", "innings", "loopNo", "matchId", "over", "points", "settledAt", "status"].sort(),
    );
    const rows = await predictionRows(MATCH);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ userId: asha.id, loopNo: 1, innings: 1, over: 0, bucket: "RUNS_6_10", status: "PENDING", points: 0 });
  });

  it("201: any later over of the current innings that has not started", async () => {
    await fixture.seed(3); // three deliveries of over 0
    expect((await submit(asha, { innings: 1, over: 1, bucket: "0-5" })).status).toBe(201);
    expect((await submit(asha, { innings: 1, over: 19, bucket: "11+" })).status).toBe(201);
  });

  it("201: over 0 of innings 2 during innings 1 (the special rule)", async () => {
    await fixture.seed(10);
    const res = await submit(asha, { innings: 2, over: 0, bucket: "0-5" });
    expect(res.status).toBe(201);
    expect(res.body.prediction).toMatchObject({ loopNo: 1, innings: 2, over: 0 });
  });

  it("different users may predict the same over", async () => {
    await fixture.seed(0);
    expect((await submit(asha, { innings: 1, over: 0, bucket: "0-5" })).status).toBe(201);
    expect((await submit(ben, { innings: 1, over: 0, bucket: "0-5" })).status).toBe(201);
  });
});

describe("POST /api/matches/:id/predictions — refused", () => {
  it.each<[string, unknown]>([
    ["no body", undefined],
    ["innings 0", { innings: 0, over: 0, bucket: "0-5" }],
    ["innings 3", { innings: 3, over: 0, bucket: "0-5" }],
    ["innings as a string", { innings: "1", over: 0, bucket: "0-5" }],
    ["a negative over", { innings: 1, over: -1, bucket: "0-5" }],
    ["a fractional over", { innings: 1, over: 1.5, bucket: "0-5" }],
    ["over as a string", { innings: 1, over: "2", bucket: "0-5" }],
    ["an over past the sanity bound", { innings: 1, over: 1001, bucket: "0-5" }],
    ["an unknown bucket", { innings: 1, over: 0, bucket: "5-10" }],
    ["a database bucket name", { innings: 1, over: 0, bucket: "RUNS_0_5" }],
    ["no bucket", { innings: 1, over: 0 }],
  ])("400 VALIDATION_ERROR for %s", async (_label, body) => {
    await fixture.seed(0);
    const res = await submit(asha, body);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("VALIDATION_ERROR");
    expect(await predictionRows(MATCH)).toHaveLength(0);
  });

  it("400 for an over beyond the innings' last over (20 overs: 0-19)", async () => {
    await fixture.seed(0);
    const res = await submit(asha, { innings: 1, over: 20, bucket: "0-5" });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatchObject({ code: "VALIDATION_ERROR", details: { fieldErrors: { over: [expect.any(String)] } } });
  });

  it("400 for a match id over 64 characters", async () => {
    const res = await submit(asha, { innings: 1, over: 0, bucket: "0-5" }, `/api/matches/${"x".repeat(65)}/predictions`);
    expect(res.status).toBe(400);
  });

  it("401 without a token, before validating anything", async () => {
    await fixture.seed(0);
    const res = await submit(null, { nonsense: true });
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("UNAUTHENTICATED");
    expect(res.headers["www-authenticate"]).toBe('Bearer realm="krikbuzz-api"');
  });

  it("401 with an invalid or an expired token", async () => {
    await fixture.seed(0);
    const body = { innings: 1, over: 0, bucket: "0-5" };
    const tampered = await request(app).post(PATH).set("Authorization", `Bearer ${asha.token}x`).send(body);
    const past = Math.floor(Date.now() / 1000) - 2 * 24 * 3600;
    const expiredToken = jwt.sign({ iat: past, exp: past + 3600 }, env.JWT_SECRET, {
      algorithm: "HS256",
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE,
      subject: asha.id,
    });
    const expired = await request(app).post(PATH).set("Authorization", `Bearer ${expiredToken}`).send(body);
    for (const res of [tampered, expired]) {
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe("UNAUTHENTICATED");
    }
    expect(await predictionRows(MATCH)).toHaveLength(0);
  });

  it("404 for an unknown match", async () => {
    const res = await submit(asha, { innings: 1, over: 0, bucket: "0-5" }, "/api/matches/no-such-match/predictions");
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("NOT_FOUND");
  });

  it("409 PREDICTION_EXISTS for a second prediction of the same over, whatever the bucket", async () => {
    await fixture.seed(0);
    expect((await submit(asha, { innings: 1, over: 0, bucket: "0-5" })).status).toBe(201);
    const again = await submit(asha, { innings: 1, over: 0, bucket: "11+" });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe("PREDICTION_EXISTS");
    const rows = await predictionRows(MATCH);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.bucket).toBe("RUNS_0_5");
  });

  it("409 OVER_STARTED once the over's first delivery is persisted, and for earlier overs", async () => {
    await fixture.seed(0);
    await fixture.persist(1); // first ball of over 0, through the real ball transaction
    const res = await submit(asha, { innings: 1, over: 0, bucket: "0-5" });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("OVER_STARTED");
    expect(await predictionRows(MATCH)).toHaveLength(0);
  });

  it("during innings 2: innings 1 is closed, innings 2 over 0 is open until it starts", async () => {
    await fixture.seed(FIRST_INNINGS_BALLS); // the innings 2 opening state
    expect((await submit(asha, { innings: 1, over: 19, bucket: "0-5" })).body.error.code).toBe("OVER_STARTED");
    expect((await submit(asha, { innings: 2, over: 0, bucket: "0-5" })).status).toBe(201);
    await fixture.persist(FIRST_INNINGS_BALLS + 1);
    expect((await submit(ben, { innings: 2, over: 0, bucket: "0-5" })).body.error.code).toBe("OVER_STARTED");
    expect((await submit(ben, { innings: 2, over: 1, bucket: "0-5" })).status).toBe(201);
  });

  it("409 PREDICTION_NOT_OPEN for innings 2 beyond over 0 during innings 1", async () => {
    await fixture.seed(0);
    const res = await submit(asha, { innings: 2, over: 1, bucket: "0-5" });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("PREDICTION_NOT_OPEN");
  });

  it("409 PREDICTION_NOT_OPEN while the match is not LIVE", async () => {
    await fixture.seed(0);
    await prisma.match.update({ where: { id: MATCH }, data: { status: "COMPLETED" } });
    expect((await submit(asha, { innings: 1, over: 0, bucket: "0-5" })).body.error.code).toBe("PREDICTION_NOT_OPEN");
  });
});

describe("GET /api/matches/:id/predictions/me", () => {
  it("returns only the caller's predictions, newest over first, with the current loop", async () => {
    await fixture.seed(0);
    await submit(asha, { innings: 1, over: 0, bucket: "0-5" });
    await submit(asha, { innings: 1, over: 2, bucket: "11+" });
    await submit(ben, { innings: 1, over: 1, bucket: "6-10" });

    const res = await request(app).get(`${PATH}/me`).set("Authorization", asha.auth);
    expect(res.status).toBe(200);
    expect(res.body.currentLoopNo).toBe(1);
    expect(res.body.predictions.map((p: { over: number; bucket: string }) => [p.over, p.bucket])).toEqual([
      [2, "11+"],
      [0, "0-5"],
    ]);
  });

  it("requires authentication and a known match", async () => {
    await fixture.seed(0);
    expect((await request(app).get(`${PATH}/me`)).status).toBe(401);
    expect((await request(app).get("/api/matches/nope/predictions/me").set("Authorization", asha.auth)).status).toBe(404);
  });
});

describe("GET /api/matches/:id/leaderboard", () => {
  it("is public, ranks by total points with shared ranks for ties, and exposes no email or auth data", async () => {
    const cara = await createUser("Cara");
    const dev = await createUser("Dev"); // no predictions: not listed
    await fixture.seed(0);
    const runs = fixture.overRuns(1, 1, 0);
    // Asha and Ben predict the same bucket (a tie); Cara another one.
    const buckets = ["0-5", "6-10", "11+"] as const;
    const best = buckets.reduce((a, b) => (pointsFor(a, runs) >= pointsFor(b, runs) ? a : b));
    const worst = buckets.reduce((a, b) => (pointsFor(a, runs) <= pointsFor(b, runs) ? a : b));
    await submit(asha, { innings: 1, over: 0, bucket: best });
    await submit(ben, { innings: 1, over: 0, bucket: best });
    await submit(cara, { innings: 1, over: 0, bucket: worst });
    await submit(cara, { innings: 1, over: 5, bucket: "0-5" }); // pending: counts as 0
    const overEnd = fixture.overSeqs(1, 1, 0).at(-1)!;
    await fixture.persistRange(1, overEnd);

    const res = await request(app).get(`/api/matches/${MATCH}/leaderboard`);
    expect(res.status).toBe(200);
    const { leaderboard } = res.body;
    expect(leaderboard).toMatchObject({ matchId: MATCH, asOfSeq: overEnd });
    expect(leaderboard.entries).toEqual([
      { rank: 1, userId: asha.id, name: "Asha", points: 10 }, // tied: listed by name
      { rank: 1, userId: ben.id, name: "Ben", points: 10 },
      { rank: 3, userId: cara.id, name: "Cara", points: pointsFor(worst, runs) },
    ]);
    expect(leaderboard.entries.map((e: { userId: string }) => e.userId)).not.toContain(dev.id);
    const text = JSON.stringify(res.body);
    for (const user of [asha, ben, cara]) expect(text).not.toContain(user.email);
    expect(text).not.toMatch(/email|password|hash|token/i);
  });

  it("sums every settled over of the match, counting each user once", async () => {
    await fixture.seed(0);
    const overs = [0, 1, 2];
    for (const over of overs) await submit(asha, { innings: 1, over, bucket: "6-10" });
    await fixture.persistRange(1, fixture.overSeqs(1, 1, 2).at(-1)!);

    const expected = overs.reduce((sum, over) => sum + pointsFor("6-10", fixture.overRuns(1, 1, over)), 0);
    const { body } = await request(app).get(`/api/matches/${MATCH}/leaderboard`);
    expect(body.leaderboard.entries).toEqual([{ rank: 1, userId: asha.id, name: "Asha", points: expected }]);
  });

  it("is empty for a match without predictions and 404 for an unknown match", async () => {
    await fixture.seed(0);
    const res = await request(app).get(`/api/matches/${MATCH}/leaderboard`);
    expect(res.status).toBe(200);
    expect(res.body.leaderboard).toEqual({ matchId: MATCH, asOfSeq: 0, entries: [] });
    expect((await request(app).get("/api/matches/nope/leaderboard")).status).toBe(404);
  });
});
