import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma, PrismaClient } from "../../src/generated/prisma/client.js";
import type { Delivery, InningsState } from "../../src/modules/scoring/scoring.types.js";
import { DEMO_INNINGS_CONFIG } from "../../src/modules/simulator/simulator.config.js";
import {
  SimulatorRepositoryError,
  type SimulatorRepositoryErrorCode,
  SimulatorStateError,
} from "../../src/modules/simulator/simulator.errors.js";
import { openingInningsState } from "../../src/modules/simulator/simulator.innings.js";
import { toBallCreateData, toMatchStateUpdateData } from "../../src/modules/simulator/simulator.mappers.js";
import { recoverMatchState } from "../../src/modules/simulator/simulator.recovery.js";
import {
  createSimulatorRepository,
  readRecoveryHead,
  type SimulatorDatabase,
  type SimulatorTransactionClient,
} from "../../src/modules/simulator/simulator.repository.js";
import { toReadyMessage } from "../../src/modules/realtime/realtime.messages.js";
import { prisma, resetDatabase } from "../support/db.js";
import { collectRecoveryHistory } from "../support/recovery-history.js";
import { simulateMatch } from "../support/simulated-match.js";

/**
 * Simulator repository against the dedicated TEST database (guarded by the
 * integration project's setup; resetDatabase re-checks the guard).
 */
// Several round trips per test to a remote database: allow more than 5 s.
vi.setConfig({ testTimeout: 60_000 });

const MATCH_ID = "sim-1";
// The first innings of a match, played through the real generator and engine.
const MATCH = simulateMatch({ matchId: MATCH_ID, seed: 7, innings: 1 });
const FIRST_INNINGS_END = MATCH.inningsEnds[0]!;
const repo = createSimulatorRepository(prisma);

/** State after `count` deliveries. */
const stateAfter = (count: number): InningsState => (count < MATCH.deliveries.length ? MATCH.before[count]! : MATCH.current);
const delivery = (seq: number): Delivery => MATCH.deliveries[seq - 1]!;

/** Writes the match as it stood after `count` deliveries, directly (no repository). */
async function seedHistory(count: number, options: { reverseInsert?: boolean } = {}): Promise<void> {
  await prisma.match.create({
    data: { id: MATCH_ID, name: "Seeded", state: { create: toMatchStateUpdateData(stateAfter(count), DEMO_INNINGS_CONFIG) } },
  });
  const balls = MATCH.deliveries.slice(0, count).map(toBallCreateData);
  if (balls.length > 0) await prisma.ball.createMany({ data: options.reverseInsert ? balls.reverse() : balls });
}

const persistArgs = (seq: number, expectedLastSeq = seq - 1) => ({
  matchId: MATCH_ID,
  expectedLastSeq,
  delivery: delivery(seq),
  nextState: stateAfter(seq),
});

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected the promise to reject");
}

async function expectRepositoryError(promise: Promise<unknown>, code: SimulatorRepositoryErrorCode): Promise<SimulatorRepositoryError> {
  const error = await rejection(promise);
  expect(error).toBeInstanceOf(SimulatorRepositoryError);
  expect((error as SimulatorRepositoryError).code).toBe(code);
  return error as SimulatorRepositoryError;
}

async function stateRow() {
  return prisma.matchState.findUniqueOrThrow({ where: { matchId: MATCH_ID } });
}

beforeEach(async () => {
  await resetDatabase();
});

afterAll(async () => {
  await resetDatabase();
  await prisma.$disconnect();
});

describe("simulated test data", () => {
  it("has a complete first innings", () => {
    expect(FIRST_INNINGS_END).toBeGreaterThan(20);
    expect(MATCH.current).toMatchObject({ innings: 2, lastSeq: FIRST_INNINGS_END + 1 });
  });
});

describe("createMatchWithState", () => {
  it("creates an UPCOMING Match and its opening MatchState with the demo config", async () => {
    const opening = await repo.createMatchWithState({ matchId: MATCH_ID, name: "Demo" });

    expect(opening).toEqual(openingInningsState({ matchId: MATCH_ID, loopNo: 1, innings: 1, lastSeq: 0, target: null }));
    expect(await prisma.match.findUniqueOrThrow({ where: { id: MATCH_ID } })).toMatchObject({ name: "Demo", status: "UPCOMING" });
    expect(await stateRow()).toMatchObject({
      loopNo: 1,
      innings: 1,
      runs: 0,
      wickets: 0,
      legalBalls: 0,
      strikerId: "team1-p01",
      nonStrikerId: "team1-p02",
      currentBowlerId: null,
      previousBowlerId: null,
      dismissedBatterIds: [],
      target: null,
      isCompleted: false,
      lastSeq: 0,
      maxLegalBalls: 120,
      maxWickets: 10,
    });
    expect(await repo.loadState(MATCH_ID)).toEqual({ state: opening, config: DEMO_INNINGS_CONFIG });
  });

  it("rejects a duplicate match with MATCH_ALREADY_EXISTS and leaves the first intact", async () => {
    await repo.createMatchWithState({ matchId: MATCH_ID, name: "First" });
    await repo.persistDelivery(persistArgs(1));

    await expectRepositoryError(repo.createMatchWithState({ matchId: MATCH_ID, name: "Second" }), "MATCH_ALREADY_EXISTS");
    expect(await prisma.match.findMany()).toHaveLength(1);
    expect(await prisma.match.findUniqueOrThrow({ where: { id: MATCH_ID } })).toMatchObject({ name: "First" });
    expect((await stateRow()).lastSeq).toBe(1);
  });

  it("does not create a MatchState when the Match already exists without one", async () => {
    await prisma.match.create({ data: { id: MATCH_ID, name: "Bare" } });
    await expectRepositoryError(repo.createMatchWithState({ matchId: MATCH_ID, name: "Demo" }), "MATCH_ALREADY_EXISTS");
    expect(await prisma.matchState.count()).toBe(0);
  });
});

describe("loading", () => {
  it("loads the mapped state and config", async () => {
    await seedHistory(17);
    expect(await repo.loadState(MATCH_ID)).toEqual({ state: stateAfter(17), config: DEMO_INNINGS_CONFIG });
  });

  it("loads every Ball in ascending seq order, whatever the insert order", async () => {
    await seedHistory(25, { reverseInsert: true });
    expect(await repo.loadAllDeliveries(MATCH_ID)).toEqual(MATCH.deliveries.slice(0, 25));
  });

  it("returns null / empty for a match without MatchState or balls", async () => {
    expect(await repo.loadState("ghost")).toBeNull();
    expect(await collectRecoveryHistory(repo, "ghost")).toBeNull();
    expect(await repo.loadAllDeliveries("ghost")).toEqual([]);
  });

  it("throws on a malformed Ball row instead of skipping it", async () => {
    await seedHistory(5);
    // Passes the database CHECKs but not the mapper: a dot ball labelled BYE.
    const dot = MATCH.deliveries.find((d) => d.seq > 5 && toBallCreateData(d).totalRuns === 0 && d.wicketType === null)!;
    await prisma.ball.create({ data: { ...toBallCreateData({ ...dot, seq: 6 }), extraType: "BYE" } });
    const error = await rejection(repo.loadAllDeliveries(MATCH_ID));
    expect(error).toBeInstanceOf(SimulatorStateError);
    expect((error as SimulatorStateError).code).toBe("INVALID_RECORD");
    expect(await rejection(collectRecoveryHistory(repo, MATCH_ID))).toBeInstanceOf(SimulatorStateError);
  });
});

describe("persistDelivery", () => {
  it("saves each delivery and its state atomically, advancing lastSeq and updatedAt", async () => {
    await repo.createMatchWithState({ matchId: MATCH_ID, name: "Demo" });
    let updatedAt = (await stateRow()).updatedAt;

    for (let seq = 1; seq <= 3; seq += 1) {
      expect(await repo.persistDelivery(persistArgs(seq))).toEqual({ lastSeq: seq });
      const row = await stateRow();
      expect(row.lastSeq).toBe(seq);
      expect(row.updatedAt.getTime()).toBeGreaterThan(updatedAt.getTime());
      updatedAt = row.updatedAt;
    }
    expect(await repo.loadState(MATCH_ID)).toEqual({ state: stateAfter(3), config: DEMO_INNINGS_CONFIG });
    expect(await repo.loadAllDeliveries(MATCH_ID)).toEqual(MATCH.deliveries.slice(0, 3));
  });

  it("saves the ball that ends an innings together with the next innings' opening state", async () => {
    await seedHistory(FIRST_INNINGS_END);
    await repo.persistDelivery({
      matchId: MATCH_ID,
      expectedLastSeq: FIRST_INNINGS_END,
      delivery: delivery(FIRST_INNINGS_END + 1),
      nextState: MATCH.current,
    });
    const loaded = await repo.loadState(MATCH_ID);
    expect(loaded?.state).toEqual(MATCH.current);
    expect(loaded?.state).toMatchObject({ innings: 2, target: delivery(FIRST_INNINGS_END + 1).runsAfter + 1 });
    const snapshot = await collectRecoveryHistory(repo, MATCH_ID);
    expect(recoverMatchState(snapshot!).status).toBe("consistent");
  });

  it("rolls back the MatchState update when the Ball insert fails (DUPLICATE_SEQUENCE)", async () => {
    await seedHistory(5);
    // A ball at seq 6 that MatchState does not account for.
    await prisma.ball.create({ data: toBallCreateData(delivery(6)) });
    const before = await stateRow();

    const error = await expectRepositoryError(repo.persistDelivery(persistArgs(6)), "DUPLICATE_SEQUENCE");
    expect(error.cause).toBeDefined();
    expect(await stateRow()).toEqual(before); // lastSeq, every field and updatedAt unchanged
    expect(await prisma.ball.count({ where: { matchId: MATCH_ID, seq: 6 } })).toBe(1);
  });

  it("rejects a stale expected lastSeq with STALE_STATE and actualLastSeq, writing nothing", async () => {
    await seedHistory(5);
    const before = await stateRow();
    const error = await expectRepositoryError(repo.persistDelivery(persistArgs(5, 4)), "STALE_STATE");
    expect(error.actualLastSeq).toBe(5);
    expect(await stateRow()).toEqual(before);
    expect(await prisma.ball.count()).toBe(5);
  });

  it("reports MATCH_STATE_NOT_FOUND when the match has no MatchState", async () => {
    const ghost = <T extends { matchId: string }>(s: T): T => ({ ...s, matchId: "ghost" });
    await expectRepositoryError(
      repo.persistDelivery({ matchId: "ghost", expectedLastSeq: 0, delivery: ghost(delivery(1)), nextState: ghost(stateAfter(1)) }),
      "MATCH_STATE_NOT_FOUND",
    );
    expect(await prisma.ball.count()).toBe(0);
  });

  it.each([
    ["a seq that does not follow expectedLastSeq", () => ({ ...persistArgs(2), expectedLastSeq: 0 })],
    ["a delivery for another match", () => ({ ...persistArgs(1), delivery: { ...delivery(1), matchId: "other" } })],
    ["a next state for another match", () => ({ ...persistArgs(1), nextState: { ...stateAfter(1), matchId: "other" } })],
    ["a next state whose lastSeq is not the delivery's", () => ({ ...persistArgs(1), nextState: stateAfter(2) })],
  ])("rejects %s before touching the database (INVALID_PERSIST_REQUEST)", async (_label, args) => {
    await repo.createMatchWithState({ matchId: MATCH_ID, name: "Demo" });
    const before = await stateRow();
    await expectRepositoryError(repo.persistDelivery(args()), "INVALID_PERSIST_REQUEST");
    expect(await stateRow()).toEqual(before);
    expect(await prisma.ball.count()).toBe(0);
  });

  it("rejects a next state the mappers refuse (a completed innings) before touching the database", async () => {
    await seedHistory(FIRST_INNINGS_END);
    const before = await stateRow();
    const completed: InningsState = { ...stateAfter(FIRST_INNINGS_END), lastSeq: FIRST_INNINGS_END + 1, isCompleted: true };
    const error = await rejection(
      repo.persistDelivery({ matchId: MATCH_ID, expectedLastSeq: FIRST_INNINGS_END, delivery: delivery(FIRST_INNINGS_END + 1), nextState: completed }),
    );
    expect(error).toBeInstanceOf(SimulatorStateError);
    expect(await stateRow()).toEqual(before);
  });

  it("lets exactly one of two concurrent writers on separate clients win; the other gets STALE_STATE", async () => {
    const clientA = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL });
    const clientB = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL });
    try {
      const repoA = createSimulatorRepository(clientA);
      const repoB = createSimulatorRepository(clientB);
      await repo.createMatchWithState({ matchId: MATCH_ID, name: "Demo" });

      for (let seq = 1; seq <= 3; seq += 1) {
        const results = await Promise.allSettled([repoA.persistDelivery(persistArgs(seq)), repoB.persistDelivery(persistArgs(seq))]);
        const fulfilled = results.filter((r) => r.status === "fulfilled");
        const rejected = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
        expect(fulfilled).toHaveLength(1);
        expect(rejected).toHaveLength(1);
        expect(rejected[0]!.reason).toBeInstanceOf(SimulatorRepositoryError);
        expect(rejected[0]!.reason).toMatchObject({ code: "STALE_STATE", actualLastSeq: seq });
        expect(await prisma.ball.count({ where: { matchId: MATCH_ID, seq } })).toBe(1);
      }
      expect(await prisma.ball.count()).toBe(3);
      expect(await repo.loadState(MATCH_ID)).toEqual({ state: stateAfter(3), config: DEMO_INNINGS_CONFIG });
    } finally {
      await Promise.all([clientA.$disconnect(), clientB.$disconnect()]);
    }
  });
});

describe("loadRecoverySnapshot", () => {
  it("returns the persisted state and every ball, which recover as consistent", async () => {
    await repo.createMatchWithState({ matchId: MATCH_ID, name: "Demo" });
    for (let seq = 1; seq <= 4; seq += 1) await repo.persistDelivery(persistArgs(seq));

    const snapshot = await collectRecoveryHistory(repo, MATCH_ID);
    expect(snapshot).toEqual({ persisted: { state: stateAfter(4), config: DEMO_INNINGS_CONFIG }, deliveries: MATCH.deliveries.slice(0, 4) });
    expect(recoverMatchState(snapshot!)).toEqual({ status: "consistent", state: stateAfter(4), config: DEMO_INNINGS_CONFIG });
  });

  it("reads one snapshot: a delivery committed between its two reads is invisible to both", async () => {
    await seedHistory(10);
    let committedDuringSnapshot = false;
    // Between the recovery head (MatchState) and the Ball read, commit ball 11 on another connection.
    const hooked = prisma.$extends({
      query: {
        async $allOperations({ operation, args, query }) {
          const result = await query(args);
          if (operation === "$queryRaw" && !committedDuringSnapshot) {
            committedDuringSnapshot = true;
            await repo.persistDelivery(persistArgs(11));
          }
          return result;
        },
      },
    });
    const snapshot = await collectRecoveryHistory(createSimulatorRepository(hooked), MATCH_ID);

    expect(committedDuringSnapshot).toBe(true);
    expect((await stateRow()).lastSeq).toBe(11); // the write really committed
    expect(snapshot!.persisted.state.lastSeq).toBe(10);
    expect(snapshot!.deliveries.map((d) => d.seq)).toEqual(Array.from({ length: 10 }, (_, i) => i + 1));
    expect(recoverMatchState(snapshot!).status).toBe("consistent");

    const later = await collectRecoveryHistory(repo, MATCH_ID);
    expect(later!.deliveries).toHaveLength(11);
    expect(recoverMatchState(later!).status).toBe("consistent");
  });

  it("includes a Ball beyond MatchState.lastSeq so recovery can detect it", async () => {
    await seedHistory(10);
    await prisma.ball.create({ data: toBallCreateData(delivery(11)) });

    const snapshot = await collectRecoveryHistory(repo, MATCH_ID);
    expect(snapshot!.persisted.state.lastSeq).toBe(10);
    expect(snapshot!.deliveries.map((d) => d.seq).at(-1)).toBe(11);
    const result = recoverMatchState(snapshot!);
    expect(result.status).toBe("failed");
    expect(result.status === "failed" && result.failure.code).toBe("STATE_MISMATCH");
  });
});

describe("recovery head (single statement)", () => {
  /** The repository on a client that records every operation, in order. */
  function observedRepository() {
    const operations: string[] = [];
    const observed = prisma.$extends({
      query: {
        async $allOperations({ operation, model, args, query }) {
          operations.push(model ? `${model}.${operation}` : operation);
          return query(args);
        },
      },
    });
    return { repository: createSimulatorRepository(observed as unknown as SimulatorDatabase), operations };
  }

  it("is the first query of the recovery transaction, after only SET TRANSACTION READ ONLY", async () => {
    await seedHistory(10);
    const { repository, operations } = observedRepository();
    const snapshot = await collectRecoveryHistory(repository, MATCH_ID);
    expect(snapshot!.deliveries).toHaveLength(10);
    expect(operations).toEqual(["$executeRawUnsafe", "$queryRaw", "Ball.findMany"]);
  });

  it("reads no Ball for a match without state or balls", async () => {
    const { repository, operations } = observedRepository();
    expect(await collectRecoveryHistory(repository, "ghost")).toBeNull();
    expect(operations).toEqual(["$executeRawUnsafe", "$queryRaw"]);
  });

  it("reports Ball rows without a MatchState with their exact count, without reading them", async () => {
    await prisma.match.create({ data: { id: MATCH_ID, name: "Orphans" } });
    await prisma.ball.createMany({ data: MATCH.deliveries.slice(0, 7).map(toBallCreateData) });
    const { repository, operations } = observedRepository();
    const error = await expectRepositoryError(collectRecoveryHistory(repository, MATCH_ID), "MATCH_STATE_NOT_FOUND");
    expect(error.message).toContain("7 Ball rows");
    expect(operations).toEqual(["$executeRawUnsafe", "$queryRaw"]);
  });

  it.each<[string, () => Promise<void>, { latestSeq: number | null; ballsWithoutState: number | null; lastSeq: number | null }]>([
    ["no match", async () => {}, { latestSeq: null, ballsWithoutState: 0, lastSeq: null }],
    ["a match with state and no balls", async () => { await repo.createMatchWithState({ matchId: MATCH_ID, name: "Demo" }); }, { latestSeq: null, ballsWithoutState: null, lastSeq: 0 }],
    ["a consistent history", () => seedHistory(12), { latestSeq: 12, ballsWithoutState: null, lastSeq: 12 }],
    ["a ball beyond lastSeq", async () => {
      await seedHistory(10);
      await prisma.ball.create({ data: toBallCreateData(delivery(11)) });
    }, { latestSeq: 11, ballsWithoutState: null, lastSeq: 10 }],
    ["balls without state", async () => {
      await prisma.match.create({ data: { id: MATCH_ID, name: "Orphans" } });
      await prisma.ball.createMany({ data: MATCH.deliveries.slice(0, 3).map(toBallCreateData) });
    }, { latestSeq: 3, ballsWithoutState: 3, lastSeq: null }],
  ])("returns the state, latest seq and orphan count for %s", async (_label, seed, expected) => {
    await seed();
    const head = await readRecoveryHead(prisma, MATCH_ID);
    expect({ latestSeq: head.latestSeq, ballsWithoutState: head.ballsWithoutState, lastSeq: head.state?.lastSeq ?? null }).toEqual(expected);
    if (head.state !== null) expect(head.state).toEqual(await prisma.matchState.findUnique({ where: { matchId: MATCH_ID } }));
  });
});

describe("loadRecoverySnapshot: missing MatchState", () => {
  it("returns null for a nonexistent match (no Match, state or balls)", async () => {
    expect(await collectRecoveryHistory(repo, "ghost")).toBeNull();
  });

  it("returns null for an existing Match with no MatchState and no Ball history", async () => {
    await prisma.match.create({ data: { id: MATCH_ID, name: "Bare" } });
    expect(await collectRecoveryHistory(repo, MATCH_ID)).toBeNull();
  });

  it("throws MATCH_STATE_NOT_FOUND for an existing Match with Ball history but no MatchState", async () => {
    await prisma.match.create({ data: { id: MATCH_ID, name: "Orphaned balls" } });
    await prisma.ball.createMany({ data: MATCH.deliveries.slice(0, 3).map(toBallCreateData) });
    const error = await expectRepositoryError(collectRecoveryHistory(repo, MATCH_ID), "MATCH_STATE_NOT_FOUND");
    expect(error.message).toContain("3 Ball rows");
  });
});

describe("loadRecoverySnapshot: read-only enforcement", () => {
  it("runs in a transaction where PostgreSQL rejects writes", async () => {
    await seedHistory(4);
    let writeError: unknown = "no write attempted";

    // The repository's own snapshot transaction, observed through a test-only
    // wrapper: after its Ball read, try a write on the same transaction.
    const observing: SimulatorDatabase = {
      match: prisma.match,
      matchState: prisma.matchState,
      ball: prisma.ball,
      $queryRaw: (query, ...values) => prisma.$queryRaw(query, ...values),
      $transaction: (fn, options) =>
        prisma.$transaction(async (tx) => {
          const wrapped: SimulatorTransactionClient = {
            match: { findUnique: (args) => tx.match.findUnique(args) },
            matchState: {
              updateMany: (args) => tx.matchState.updateMany(args),
              findUnique: (args) => tx.matchState.findUnique(args),
            },
            ball: {
              create: (args) => tx.ball.create(args),
              findFirst: (args) => tx.ball.findFirst(args),
              findMany: async (args) => {
                const rows = await tx.ball.findMany(args);
                writeError = await rejection(
                  tx.$executeRawUnsafe(`UPDATE "Match" SET "name" = 'written in snapshot' WHERE "id" = '${MATCH_ID}'`),
                );
                return rows;
              },
            },
            $executeRawUnsafe: (query) => tx.$executeRawUnsafe(query),
            $queryRaw: (query, ...values) => tx.$queryRaw(query, ...values),
          };
          return fn(wrapped);
        }, options),
    };

    // The rejected write aborts the transaction; whatever the snapshot call
    // then does, the write must not have happened.
    await collectRecoveryHistory(createSimulatorRepository(observing), MATCH_ID).catch(() => undefined);

    expect(writeError).toBeInstanceOf(Prisma.PrismaClientKnownRequestError);
    // SQLSTATE 25006: read_only_sql_transaction.
    expect((writeError as Prisma.PrismaClientKnownRequestError).meta).toMatchObject({ code: "25006" });
    expect((await prisma.match.findUniqueOrThrow({ where: { id: MATCH_ID } })).name).toBe("Seeded");
  });
});

describe("updateMatchStatus", () => {
  it("sets the status; creation alone leaves it UPCOMING", async () => {
    await repo.createMatchWithState({ matchId: MATCH_ID, name: "Demo" });
    expect((await prisma.match.findUniqueOrThrow({ where: { id: MATCH_ID } })).status).toBe("UPCOMING");

    await repo.updateMatchStatus(MATCH_ID, "LIVE");
    expect((await prisma.match.findUniqueOrThrow({ where: { id: MATCH_ID } })).status).toBe("LIVE");
    await repo.updateMatchStatus(MATCH_ID, "COMPLETED");
    expect((await prisma.match.findUniqueOrThrow({ where: { id: MATCH_ID } })).status).toBe("COMPLETED");
    expect((await stateRow()).lastSeq).toBe(0); // MatchState untouched
  });

  it("reports MATCH_NOT_FOUND for an unknown match", async () => {
    await expectRepositoryError(repo.updateMatchStatus("ghost", "LIVE"), "MATCH_NOT_FOUND");
  });
});

describe("loadDeliveriesAfter", () => {
  const OTHER_ID = "sim-2";
  const OTHER = simulateMatch({ matchId: OTHER_ID, seed: 8, deliveries: 6 });

  async function seedBoth(count: number): Promise<void> {
    await seedHistory(count, { reverseInsert: true }); // stored out of seq order
    await prisma.match.create({
      data: { id: OTHER_ID, name: "Other", state: { create: toMatchStateUpdateData(OTHER.current, DEMO_INNINGS_CONFIG) } },
    });
    await prisma.ball.createMany({ data: OTHER.deliveries.map(toBallCreateData) });
  }

  it("returns only the match's balls with seq > afterSeq, ascending, mapped to Delivery", async () => {
    await seedBoth(20);
    const page = await repo.loadDeliveriesAfter(MATCH_ID, 7, 1_000);
    expect(page).toEqual(MATCH.deliveries.slice(7, 20)); // seq 8..20, mapped exactly as fromBallRecord does
    expect(page.every((d) => d.matchId === MATCH_ID)).toBe(true);
    expect(page[0]!.seq).toBe(8); // strictly greater than afterSeq
  });

  it("applies the page limit and pages contiguously", async () => {
    await seedBoth(20);
    const first = await repo.loadDeliveriesAfter(MATCH_ID, 0, 6);
    const second = await repo.loadDeliveriesAfter(MATCH_ID, first.at(-1)!.seq, 6);
    expect(first.map((d) => d.seq)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(second.map((d) => d.seq)).toEqual([7, 8, 9, 10, 11, 12]);
  });

  it("returns an empty page after the last ball, and for an unknown match", async () => {
    await seedBoth(20);
    expect(await repo.loadDeliveriesAfter(MATCH_ID, 20, 10)).toEqual([]);
    expect(await repo.loadDeliveriesAfter(MATCH_ID, 999, 10)).toEqual([]);
    expect(await repo.loadDeliveriesAfter("ghost", 0, 10)).toEqual([]);
  });

  it("rejects invalid arguments with INVALID_QUERY", async () => {
    await expectRepositoryError(repo.loadDeliveriesAfter("", 0, 10), "INVALID_QUERY");
    await expectRepositoryError(repo.loadDeliveriesAfter(MATCH_ID, -1, 10), "INVALID_QUERY");
    await expectRepositoryError(repo.loadDeliveriesAfter(MATCH_ID, 0, 0), "INVALID_QUERY");
  });

  it("throws on a malformed row in the page instead of skipping it", async () => {
    await seedHistory(5);
    const dot = MATCH.deliveries.find((d) => d.seq > 5 && toBallCreateData(d).totalRuns === 0 && d.wicketType === null)!;
    await prisma.ball.create({ data: { ...toBallCreateData({ ...dot, seq: 6 }), extraType: "BYE" } }); // passes DB CHECKs, not the mapper
    const error = await rejection(repo.loadDeliveriesAfter(MATCH_ID, 0, 10));
    expect(error).toBeInstanceOf(SimulatorStateError);
    expect((error as SimulatorStateError).code).toBe("INVALID_RECORD");
    // A page that does not reach the bad row still loads.
    expect(await repo.loadDeliveriesAfter(MATCH_ID, 0, 5)).toEqual(MATCH.deliveries.slice(0, 5));
  });

  it("does not modify any data", async () => {
    await seedBoth(10);
    const before = await prisma.ball.findMany({ orderBy: [{ matchId: "asc" }, { seq: "asc" }] });
    const stateBefore = await stateRow();
    await repo.loadDeliveriesAfter(MATCH_ID, 3, 4);
    expect(await prisma.ball.findMany({ orderBy: [{ matchId: "asc" }, { seq: "asc" }] })).toEqual(before);
    expect(await stateRow()).toEqual(stateBefore);
  });
});

describe("loadMatchSnapshot", () => {
  it("returns null for an unknown match and for a Match with neither state nor balls", async () => {
    expect(await repo.loadMatchSnapshot("ghost")).toBeNull();
    await prisma.match.create({ data: { id: MATCH_ID, name: "Bare" } });
    expect(await repo.loadMatchSnapshot(MATCH_ID)).toBeNull();
  });

  it("throws MATCH_STATE_NOT_FOUND for Ball history without a MatchState", async () => {
    await prisma.match.create({ data: { id: MATCH_ID, name: "Orphaned balls" } });
    await prisma.ball.createMany({ data: MATCH.deliveries.slice(0, 2).map(toBallCreateData) });
    await expectRepositoryError(repo.loadMatchSnapshot(MATCH_ID), "MATCH_STATE_NOT_FOUND");
  });

  it("rejects an empty matchId with INVALID_QUERY", async () => {
    await expectRepositoryError(repo.loadMatchSnapshot(""), "INVALID_QUERY");
  });

  it("describes a new match: lastSeq 0, the opening state, status UPCOMING", async () => {
    const opening = await repo.createMatchWithState({ matchId: MATCH_ID, name: "Demo" });
    const snapshot = await repo.loadMatchSnapshot(MATCH_ID);
    expect(snapshot).toEqual({
      match: { id: MATCH_ID, name: "Demo", status: "UPCOMING" },
      state: opening,
      config: DEMO_INNINGS_CONFIG,
      lastSeq: 0,
    });
    expect(toReadyMessage(snapshot!)).toMatchObject({ type: "ready", lastSeq: 0, match: { status: "UPCOMING" } });
  });

  it("matches the persisted state and status, with lastSeq = the latest stored ball", async () => {
    await repo.createMatchWithState({ matchId: MATCH_ID, name: "Demo" });
    for (let seq = 1; seq <= 4; seq += 1) await repo.persistDelivery(persistArgs(seq));
    await repo.updateMatchStatus(MATCH_ID, "LIVE");

    const snapshot = await repo.loadMatchSnapshot(MATCH_ID);
    const persisted = await repo.loadState(MATCH_ID);
    expect(snapshot).toEqual({ match: { id: MATCH_ID, name: "Demo", status: "LIVE" }, ...persisted!, lastSeq: 4 });
    expect(snapshot!.lastSeq).toBe((await repo.loadAllDeliveries(MATCH_ID)).at(-1)!.seq);
  });

  it.each([
    ["an extra ball beyond lastSeq", async () => {
      await seedHistory(10);
      await prisma.ball.create({ data: toBallCreateData(delivery(11)) });
    }],
    ["a lastSeq ahead of the stored balls", async () => {
      await prisma.match.create({
        data: { id: MATCH_ID, name: "Seeded", state: { create: toMatchStateUpdateData(stateAfter(10), DEMO_INNINGS_CONFIG) } },
      });
      await prisma.ball.createMany({ data: MATCH.deliveries.slice(0, 9).map(toBallCreateData) });
    }],
  ])("throws INCONSISTENT_SNAPSHOT for %s instead of handing out a wrong cursor", async (_label, seed) => {
    await seed();
    await expectRepositoryError(repo.loadMatchSnapshot(MATCH_ID), "INCONSISTENT_SNAPSHOT");
  });

  it("returns consistent snapshots, never going backwards, while deliveries and status changes commit concurrently", async () => {
    await seedHistory(10);
    let writing = true;
    let persistedThrough = 10;
    const writer = (async () => {
      for (let seq = 11; seq <= 40; seq += 1) {
        await repo.persistDelivery(persistArgs(seq));
        persistedThrough = seq;
        if (seq % 5 === 0) await repo.updateMatchStatus(MATCH_ID, seq % 10 === 0 ? "LIVE" : "UPCOMING");
      }
      writing = false;
    })();
    const reader = async () => {
      const seen: number[] = [];
      while (writing) {
        const floor = persistedThrough; // committed before this read started
        const snapshot = (await repo.loadMatchSnapshot(MATCH_ID))!; // throws INCONSISTENT_SNAPSHOT on a torn read
        expect(snapshot.lastSeq).toBeGreaterThanOrEqual(floor);
        expect(snapshot.state).toEqual(stateAfter(snapshot.lastSeq));
        seen.push(snapshot.lastSeq);
      }
      return seen;
    };
    const [, ...readers] = await Promise.all([writer, reader(), reader(), reader()]);
    for (const seen of readers) {
      expect(seen.length).toBeGreaterThan(0);
      expect(seen).toEqual([...seen].sort((a, b) => a - b)); // never backwards
    }
    expect(new Set(readers.flat()).size).toBeGreaterThan(1); // the reads really overlapped the writes
    expect((await repo.loadMatchSnapshot(MATCH_ID))!).toMatchObject({ lastSeq: 40, state: stateAfter(40), match: { status: "LIVE" } });
  });

  it("reads the snapshot with exactly one raw statement, no model queries and no interactive transaction", async () => {
    await seedHistory(10);
    const operations: string[] = [];
    let transactions = 0;
    const observed = prisma.$extends({
      query: {
        async $allOperations({ operation, model, args, query }) {
          operations.push(model ? `${model}.${operation}` : operation);
          return query(args);
        },
      },
    });
    const db: SimulatorDatabase = {
      match: observed.match,
      matchState: observed.matchState,
      ball: observed.ball,
      $queryRaw: (query, ...values) => observed.$queryRaw(query, ...values),
      $transaction: (fn, options) => {
        transactions += 1;
        return observed.$transaction(fn as never, options) as never;
      },
    };
    const snapshot = await createSimulatorRepository(db).loadMatchSnapshot(MATCH_ID);
    expect(snapshot).toMatchObject({ lastSeq: 10, state: stateAfter(10) });
    expect(operations).toEqual(["$queryRaw"]);
    expect(transactions).toBe(0);
  });

  it("builds a ready message from the loaded snapshot without internal fields", async () => {
    await seedHistory(15);
    const message = toReadyMessage((await repo.loadMatchSnapshot(MATCH_ID))!);
    const json = JSON.stringify(message);
    for (const internal of ["updatedAt", "createdAt", "isCompleted", '"id"']) expect(json).not.toContain(internal);
    expect(message.lastSeq).toBe(15);
  });
});
