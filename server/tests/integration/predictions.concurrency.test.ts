import pg from "pg";
import request from "supertest";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../../src/app.js";
import { createPredictionRepository } from "../../src/modules/predictions/predictions.repository.js";
import { pointsFor } from "../../src/modules/predictions/predictions.scoring.js";
import { createFeedManager, type SubscriberSink } from "../../src/modules/realtime/realtime.feed.js";
import { startBallNotificationListener } from "../../src/modules/realtime/realtime.listener.js";
import { toBallCreateData } from "../../src/modules/simulator/simulator.mappers.js";
import {
  BALL_NOTIFICATION_CHANNEL,
  createSimulatorRepository,
  LEADERBOARD_NOTIFICATION_CHANNEL,
  type SimulatorDatabase,
  type SimulatorTransactionClient,
} from "../../src/modules/simulator/simulator.repository.js";
import { prisma, resetDatabase } from "../support/db.js";
import { directTestUrl } from "../support/direct-test-url.js";
import {
  createUser,
  gate,
  matchFixture,
  predictionRows,
  type TestUser,
  track,
  waitForLockWaiter,
} from "../support/prediction-fixtures.js";
import { simulateMatch } from "../support/simulated-match.js";

/**
 * Prediction concurrency and settlement against the dedicated TEST database
 * (guarded). Every ball goes through the real persistDelivery transaction;
 * every submission through the real HTTP route and its FOR UPDATE lock. These
 * prove the row-lock behaviour on real PostgreSQL, which mocks cannot.
 */
vi.setConfig({ testTimeout: 120_000 });

const app = createApp();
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

const submit = (matchId: string, user: TestUser, body: object, server = app) =>
  request(server).post(`/api/matches/${matchId}/predictions`).set("Authorization", user.auth).send(body);

/**
 * The test client as a SimulatorDatabase whose transactions run `hooks`:
 * `beforeBallCreate` after the MatchState compare-and-update (the row lock is
 * held) and before the Ball insert; `onQuery` before every raw query.
 */
function interceptTransaction(hooks: { beforeBallCreate?: () => Promise<void>; onQuery?: (sql: string) => void }): SimulatorDatabase {
  return {
    match: prisma.match,
    matchState: prisma.matchState,
    ball: prisma.ball,
    $queryRaw: (query, ...values) => prisma.$queryRaw(query, ...values),
    $transaction: (fn, options) =>
      prisma.$transaction(async (tx) => {
        const wrapped: SimulatorTransactionClient = {
          matchState: {
            updateMany: (args) => tx.matchState.updateMany(args),
            findUnique: (args) => tx.matchState.findUnique(args),
          },
          match: { findUnique: (args) => tx.match.findUnique(args) },
          ball: {
            create: async (args) => {
              await hooks.beforeBallCreate?.();
              return tx.ball.create(args);
            },
            findMany: (args) => tx.ball.findMany(args),
            findFirst: (args) => tx.ball.findFirst(args),
          },
          $executeRawUnsafe: (query) => tx.$executeRawUnsafe(query),
          $queryRaw: (query, ...values) => {
            hooks.onQuery?.(query.join("$?"));
            return tx.$queryRaw(query, ...values) as never;
          },
        };
        return fn(wrapped);
      }, options),
  };
}

describe("1. simultaneous submissions by one user for one over", () => {
  it("saves exactly one; every other gets 409 PREDICTION_EXISTS", async () => {
    const f = matchFixture({ matchId: "race-dup", seed: 7 });
    await f.seed(0);
    const buckets = ["0-5", "6-10", "11+", "0-5", "6-10", "11+"];
    const responses = await Promise.all(buckets.map((bucket) => submit(f.matchId, asha, { innings: 1, over: 0, bucket })));

    const statuses = responses.map((r) => r.status).sort();
    expect(statuses).toEqual([201, 409, 409, 409, 409, 409]);
    for (const r of responses.filter((r) => r.status === 409)) expect(r.body.error.code).toBe("PREDICTION_EXISTS");
    const rows = await predictionRows(f.matchId);
    expect(rows).toHaveLength(1);
    const winner = responses.find((r) => r.status === 201)!;
    expect(rows[0]!.id).toBe(winner.body.prediction.id);
  });

  it("does not block other users: simultaneous submissions by different users all succeed", async () => {
    const f = matchFixture({ matchId: "race-users", seed: 7 });
    await f.seed(0);
    const users = [asha, ben, await createUser("Cara"), await createUser("Dev")];
    const responses = await Promise.all(users.map((user) => submit(f.matchId, user, { innings: 1, over: 0, bucket: "6-10" })));
    expect(responses.map((r) => r.status)).toEqual([201, 201, 201, 201]);
    expect(await predictionRows(f.matchId)).toHaveLength(4);
  });
});

describe("2. a submission racing the first ball of its over (same MatchState row lock)", () => {
  it("ball first: the submission waits for the ball's lock, then sees the committed ball → 409 OVER_STARTED", async () => {
    const f = matchFixture({ matchId: "race-ball-first", seed: 7 });
    await f.seed(0);
    const lockHeld = gate();
    const release = gate();
    const ball = track(
      f.persist(
        1,
        interceptTransaction({
          beforeBallCreate: async () => {
            lockHeld.open();
            await release.promise;
          },
        }),
      ),
    );
    await lockHeld.promise; // the ball transaction holds the MatchState row lock

    const submission = track(submit(f.matchId, asha, { innings: 1, over: 0, bucket: "0-5" }).then((r) => r));
    await waitForLockWaiter(); // the submission's FOR UPDATE is blocked on that lock
    expect(submission.settled()).toBe(false);

    release.open();
    await ball.promise;
    const res = await submission.promise;
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("OVER_STARTED");
    expect(await predictionRows(f.matchId)).toHaveLength(0);
    expect(await prisma.ball.count({ where: { matchId: f.matchId } })).toBe(1);
  });

  it("submission first: the ball waits for the submission's lock; the prediction is saved and later settled", async () => {
    const f = matchFixture({ matchId: "race-pred-first", seed: 7 });
    await f.seed(0);
    const lockHeld = gate();
    const release = gate();
    const holding = createApp({
      predictions: createPredictionRepository(prisma, {
        afterLock: async () => {
          lockHeld.open();
          await release.promise;
        },
      }),
    });
    const submission = track(submit(f.matchId, asha, { innings: 1, over: 0, bucket: "6-10" }, holding).then((r) => r));
    await lockHeld.promise; // the submission holds the MatchState row lock

    const ball = track(f.persist(1));
    await waitForLockWaiter(); // the ball's compare-and-update is blocked on that lock
    expect(ball.settled()).toBe(false);
    expect(await prisma.ball.count({ where: { matchId: f.matchId } })).toBe(0);

    release.open();
    const res = await submission.promise;
    expect(res.status).toBe(201);
    await ball.promise;

    // Over 0 has started now: nobody else can predict it.
    expect((await submit(f.matchId, ben, { innings: 1, over: 0, bucket: "6-10" })).body.error.code).toBe("OVER_STARTED");
    // The prediction made before the first ball is settled when the over ends.
    const overEnd = f.overSeqs(1, 1, 0).at(-1)!;
    await f.persistRange(2, overEnd);
    const [row] = await predictionRows(f.matchId);
    const runs = f.overRuns(1, 1, 0);
    expect(row).toMatchObject({ userId: asha.id, status: "SETTLED", actualRuns: runs, points: pointsFor("6-10", runs) });
  });

  it("many submissions racing the first ball: each is either saved before it (and settled) or refused", async () => {
    const f = matchFixture({ matchId: "race-many", seed: 7 });
    await f.seed(0);
    const users = await Promise.all(["U1", "U2", "U3", "U4", "U5", "U6", "U7", "U8"].map(createUser));
    const submissions = users.map((user) => submit(f.matchId, user, { innings: 1, over: 0, bucket: "0-5" }).then((r) => r));
    const firstBall = f.persist(1);
    const responses = await Promise.all(submissions);
    await firstBall;
    for (const r of responses) expect([201, 409]).toContain(r.status);
    const saved = responses.filter((r) => r.status === 201).map((r) => r.body.prediction.id).sort();

    await f.persistRange(2, f.overSeqs(1, 1, 0).at(-1)!);
    const rows = await predictionRows(f.matchId);
    expect(rows.map((r) => r.id).sort()).toEqual(saved);
    for (const row of rows) expect(row.status).toBe("SETTLED"); // none slipped in after the first ball unsettled
  });
});

/** A first innings that ends before its 120th legal ball, and in the middle of an over. */
function inningsEndingMidOver(): { seed: number; lastOver: number; firstBallOfLastOver: number; inningsEnd: number } {
  for (let seed = 1; seed < 500; seed += 1) {
    const match = simulateMatch({ matchId: "mid-over", seed, innings: 1 });
    const last = toBallCreateData(match.deliveries.at(-1)!);
    if (last.legalBallsAfter % 6 !== 0 && last.over < 18) {
      const firstBallOfLastOver = match.deliveries.findIndex((d) => d.innings === 1 && d.over === last.over);
      return { seed, lastOver: last.over, firstBallOfLastOver, inningsEnd: match.deliveries.length };
    }
  }
  throw new Error("no seed found");
}

describe("3 + 4. an innings ending mid-over", () => {
  it("settles the incomplete over with the runs actually scored and voids the overs that never start", async () => {
    const scenario = inningsEndingMidOver();
    const f = matchFixture({ matchId: "mid-over", seed: scenario.seed, innings: 2 });
    await f.seed(scenario.firstBallOfLastOver); // just before the last over's first ball
    const { lastOver } = scenario;
    expect((await submit(f.matchId, asha, { innings: 1, over: lastOver, bucket: "0-5" })).status).toBe(201);
    expect((await submit(f.matchId, asha, { innings: 1, over: lastOver + 1, bucket: "6-10" })).status).toBe(201);
    expect((await submit(f.matchId, ben, { innings: 1, over: 19, bucket: "11+" })).status).toBe(201);
    expect((await submit(f.matchId, ben, { innings: 2, over: 0, bucket: "0-5" })).status).toBe(201); // the special rule

    await f.persistRange(scenario.firstBallOfLastOver + 1, scenario.inningsEnd);
    const runs = f.overRuns(1, 1, lastOver);
    const legal = f.match.deliveries.filter((d) => d.innings === 1 && d.over === lastOver && toBallCreateData(d).isLegal).length;
    expect(legal).toBeLessThan(6); // really mid-over

    const rows = await predictionRows(f.matchId);
    const byOver = (innings: number, over: number) => rows.find((r) => r.innings === innings && r.over === over)!;
    expect(byOver(1, lastOver)).toMatchObject({ status: "SETTLED", actualRuns: runs, points: pointsFor("0-5", runs) });
    expect(byOver(1, lastOver).settledAt).toBeInstanceOf(Date);
    for (const over of [lastOver + 1, 19]) {
      expect(byOver(1, over)).toMatchObject({ status: "VOID", points: 0, actualRuns: null });
      expect(byOver(1, over).settledAt).toBeInstanceOf(Date);
    }
    // The next innings' prediction is untouched by the first innings' end...
    expect(byOver(2, 0)).toMatchObject({ status: "PENDING", points: 0 });
    // ...and settled by the end of its own over.
    await f.persistRange(scenario.inningsEnd + 1, f.overSeqs(1, 2, 0).at(-1)!);
    const after = (await predictionRows(f.matchId)).find((r) => r.innings === 2 && r.over === 0)!;
    expect(after).toMatchObject({ status: "SETTLED", actualRuns: f.overRuns(1, 2, 0) });
  });
});

describe("5. the same over in a later loop", () => {
  it("is a different prediction: allowed again, settled only by that loop's over", async () => {
    // Two complete innings = loop 1; the state after them is loop 2, innings 1.
    const f = matchFixture({ matchId: "loops", seed: 11, innings: 3 });
    const loopEnd = f.match.inningsEnds[1]! + 1;
    await f.seed(loopEnd);
    expect(f.stateAfter(loopEnd)).toMatchObject({ loopNo: 2, innings: 1, legalBalls: 0 });
    // The user's loop-1 prediction of innings 1, over 0 (already settled long ago).
    await prisma.prediction.create({
      data: {
        userId: asha.id,
        matchId: f.matchId,
        loopNo: 1,
        innings: 1,
        over: 0,
        bucket: "RUNS_0_5",
        status: "SETTLED",
        points: 3,
        actualRuns: 7,
        settledAt: new Date(),
      },
    });

    const res = await submit(f.matchId, asha, { innings: 1, over: 0, bucket: "11+" });
    expect(res.status).toBe(201);
    expect(res.body.prediction).toMatchObject({ loopNo: 2, innings: 1, over: 0 });
    expect((await submit(f.matchId, asha, { innings: 1, over: 0, bucket: "0-5" })).body.error.code).toBe("PREDICTION_EXISTS");

    await f.persistRange(loopEnd + 1, f.overSeqs(2, 1, 0).at(-1)!);
    const rows = await predictionRows(f.matchId);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ loopNo: 1, status: "SETTLED", points: 3, actualRuns: 7 }); // untouched
    const runs = f.overRuns(2, 1, 0);
    expect(rows[1]).toMatchObject({ loopNo: 2, status: "SETTLED", actualRuns: runs, points: pointsFor("11+", runs) });

    const { body } = await request(app).get(`/api/matches/${f.matchId}/leaderboard`);
    expect(body.leaderboard.entries).toEqual([{ rank: 1, userId: asha.id, name: "Asha", points: 3 + pointsFor("11+", runs) }]);
  });
});

describe("6. a failed ball transaction", () => {
  it("rolls back the ball, the state and the settlement together", async () => {
    const f = matchFixture({ matchId: "rollback", seed: 7 });
    const overEnd = f.overSeqs(1, 1, 0).at(-1)!;
    await f.seed(overEnd - 1); // every ball of over 0 but its last
    await prisma.prediction.create({ data: { userId: asha.id, matchId: f.matchId, loopNo: 1, innings: 1, over: 0, bucket: "RUNS_6_10" } });

    const queries: string[] = [];
    const failing = interceptTransaction({
      onQuery: (sql) => {
        queries.push(sql);
        // Fails after the settlement UPDATE ran, at the ball notification.
        if (sql.includes(`pg_notify('${BALL_NOTIFICATION_CHANNEL}'`)) throw new Error("injected failure after settlement");
      },
    });
    await expect(f.persist(overEnd, failing)).rejects.toMatchObject({ code: "DATABASE_ERROR" });
    expect(queries.some((sql) => sql.includes(`"status" = 'SETTLED'`))).toBe(true); // settlement did run in the transaction

    expect(await prisma.ball.count({ where: { matchId: f.matchId } })).toBe(overEnd - 1);
    expect((await prisma.matchState.findUniqueOrThrow({ where: { matchId: f.matchId } })).lastSeq).toBe(overEnd - 1);
    const [pending] = await predictionRows(f.matchId);
    expect(pending).toMatchObject({ status: "PENDING", points: 0, actualRuns: null, settledAt: null });

    // The same ball, persisted normally, settles it.
    await f.persist(overEnd);
    const [settled] = await predictionRows(f.matchId);
    expect(settled).toMatchObject({ status: "SETTLED", actualRuns: f.overRuns(1, 1, 0) });
  });
});

describe("7. leaderboard totals and ranking across overs and users", () => {
  it("ranks by total points (ties share a rank) and lists each user once", async () => {
    const f = matchFixture({ matchId: "ranking", seed: 7 });
    await f.seed(0);
    const cara = await createUser("Cara");
    const plan: [TestUser, number, "0-5" | "6-10" | "11+"][] = [
      [asha, 0, "0-5"],
      [asha, 1, "6-10"],
      [ben, 0, "6-10"],
      [ben, 1, "11+"],
      [cara, 0, "11+"],
      [cara, 1, "0-5"],
    ];
    for (const [user, over, bucket] of plan) expect((await submit(f.matchId, user, { innings: 1, over, bucket })).status).toBe(201);
    await f.persistRange(1, f.overSeqs(1, 1, 1).at(-1)!);

    const totals = new Map<string, number>();
    for (const [user, over, bucket] of plan) totals.set(user.id, (totals.get(user.id) ?? 0) + pointsFor(bucket, f.overRuns(1, 1, over)));
    const users = [asha, ben, cara];
    const expected = users
      .map((u) => ({ userId: u.id, name: u.name, points: totals.get(u.id)! }))
      .sort((a, b) => b.points - a.points || a.name.localeCompare(b.name))
      .map((entry) => ({ rank: 1 + users.filter((u) => totals.get(u.id)! > entry.points).length, ...entry }));

    const { body } = await request(app).get(`/api/matches/${f.matchId}/leaderboard`);
    expect(body.leaderboard.entries).toEqual(expected);
  });
});

describe("8. leaderboard notifications", () => {
  let listener: pg.Client;
  const received: { channel: string; payload: string }[] = [];

  beforeAll(async () => {
    listener = new pg.Client({ connectionString: directTestUrl(), application_name: "krikbuzz-prediction-test-listener" });
    listener.on("error", () => {});
    listener.on("notification", (msg) => received.push({ channel: msg.channel, payload: msg.payload ?? "" }));
    await listener.connect();
    await listener.query(`LISTEN ${BALL_NOTIFICATION_CHANNEL}`);
    await listener.query(`LISTEN ${LEADERBOARD_NOTIFICATION_CHANNEL}`);
  });

  afterEach(() => {
    received.length = 0;
  });

  afterAll(async () => {
    await listener.query("UNLISTEN *").catch(() => {});
    await listener.end();
  });

  const waitFor = async (predicate: () => boolean, what: string) => {
    const deadline = Date.now() + 15_000;
    while (!predicate()) {
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  };

  it("arrive after the ball's notification, only for a ball that settled predictions, never for a rollback", async () => {
    const f = matchFixture({ matchId: "notify", seed: 7 });
    const overEnd = f.overSeqs(1, 1, 0).at(-1)!;
    await f.seed(overEnd - 2);
    await submit(f.matchId, asha, { innings: 1, over: 1, bucket: "0-5" });
    await prisma.prediction.create({ data: { userId: asha.id, matchId: f.matchId, loopNo: 1, innings: 1, over: 0, bucket: "RUNS_0_5" } });

    await f.persist(overEnd - 1); // settles nothing
    const failing = interceptTransaction({
      onQuery: (sql) => {
        if (sql.includes(`pg_notify('${LEADERBOARD_NOTIFICATION_CHANNEL}'`)) throw new Error("injected");
      },
    });
    await expect(f.persist(overEnd, failing)).rejects.toBeDefined(); // rolled back: no notification at all
    await f.persist(overEnd); // settles over 0
    await waitFor(() => received.some((n) => n.channel === LEADERBOARD_NOTIFICATION_CHANNEL), "the leaderboard notification");
    await new Promise((resolve) => setTimeout(resolve, 300)); // anything else in flight

    const mine = received.filter((n) => JSON.parse(n.payload).matchId === f.matchId);
    expect(mine).toEqual([
      { channel: BALL_NOTIFICATION_CHANNEL, payload: JSON.stringify({ matchId: f.matchId, seq: overEnd - 1 }) },
      { channel: BALL_NOTIFICATION_CHANNEL, payload: JSON.stringify({ matchId: f.matchId, seq: overEnd }) },
      { channel: LEADERBOARD_NOTIFICATION_CHANNEL, payload: JSON.stringify({ matchId: f.matchId, seq: overEnd }) },
    ]);
  });

  it("never delay the ball: a subscriber gets the settling ball while the leaderboard read is held, then the fresh leaderboard", async () => {
    const f = matchFixture({ matchId: "no-delay", seed: 7 });
    const overEnd = f.overSeqs(1, 1, 0).at(-1)!;
    await f.seed(overEnd - 1);
    await prisma.prediction.create({ data: { userId: asha.id, matchId: f.matchId, loopNo: 1, innings: 1, over: 0, bucket: "RUNS_6_10" } });

    const readHeld = gate();
    const predictions = createPredictionRepository(prisma);
    const feeds = createFeedManager({
      store: createSimulatorRepository(prisma),
      leaderboard: {
        loadLeaderboard: async (matchId) => {
          await readHeld.promise;
          return predictions.loadLeaderboard(matchId);
        },
      },
      log: () => {},
    });
    const realtime = startBallNotificationListener({
      connectionString: directTestUrl(),
      name: "prediction-test",
      log: () => {},
      onNotification: (n) => feeds.onNotification(n),
      onLeaderboardNotification: (n) => feeds.onLeaderboardNotification(n),
    });
    try {
      expect(await realtime.ready).toBe(true);
      const messages: { type: string; seq?: number; [key: string]: unknown }[] = [];
      const sink: SubscriberSink = { send: (data) => void messages.push(JSON.parse(data)), close: () => {} };
      const subscription = feeds.subscribe({ matchId: f.matchId, since: null, sink });
      await waitFor(() => subscription.state === "live", "the subscriber to go live");

      await f.persist(overEnd);
      await waitFor(() => messages.some((m) => m.type === "ball" && m.seq === overEnd), "the settling ball");
      expect(messages.map((m) => m.type)).toEqual(["ready", "ball"]); // the leaderboard read is still held

      readHeld.open();
      await waitFor(() => messages.some((m) => m.type === "leaderboard"), "the leaderboard message");
      const runs = f.overRuns(1, 1, 0);
      expect(messages.at(-1)).toEqual({
        type: "leaderboard",
        matchId: f.matchId,
        seq: overEnd,
        asOfSeq: overEnd,
        entries: [{ rank: 1, userId: asha.id, name: "Asha", points: pointsFor("6-10", runs) }],
      });
      expect(subscription.lastSentSeq).toBe(overEnd); // the leaderboard did not move the cursor
    } finally {
      await realtime.stop();
      await feeds.stop();
    }
  });
});

describe("9. predictions during a chat burst", () => {
  it("prediction submission and settlement are unaffected by a concurrent chat burst on the same match", async () => {
    const f = matchFixture({ matchId: "chat-and-predict", seed: 7 });
    await f.seed(0);
    const { ChatRateLimiter } = await import("../../src/modules/chat/chat.rate-limit.js");
    const chatApp = createApp({ chat: { rateLimiter: new ChatRateLimiter([{ max: 10_000, windowMs: 1_000 }]) } });
    const burst = Promise.all(
      Array.from({ length: 30 }, (_, i) =>
        request(chatApp).post(`/api/matches/${f.matchId}/chat`).set("Authorization", (i % 2 ? asha : ben).auth).send({ text: `chat ${i}` }),
      ),
    );
    const prediction = await submit(f.matchId, asha, { innings: 1, over: 0, bucket: "6-10" });
    expect(prediction.status).toBe(201);
    await f.persistRange(1, f.overSeqs(1, 1, 0).at(-1)!); // the whole first over, during the burst
    expect((await burst).every((r) => r.status === 201)).toBe(true);
    const [row] = await predictionRows(f.matchId);
    const runs = f.overRuns(1, 1, 0);
    expect(row).toMatchObject({ status: "SETTLED", actualRuns: runs, points: pointsFor("6-10", runs) });
    expect(await prisma.chatMessage.count({ where: { matchId: f.matchId } })).toBe(30);
  });
});
