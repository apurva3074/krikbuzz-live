import { describe, expect, it } from "vitest";
import { type Ball, type MatchState, Prisma } from "../../src/generated/prisma/client.js";
import { SimulatorRepositoryError, SimulatorStateError } from "../../src/modules/simulator/simulator.errors.js";
import { INT4_MAX } from "../../src/modules/simulator/simulator.innings.js";
import { toBallCreateData } from "../../src/modules/simulator/simulator.mappers.js";
import {
  BALL_NOTIFICATION_CHANNEL,
  ballNotificationPayload,
  createSimulatorRepository,
  MAX_DELIVERY_PAGE_SIZE,
  type SimulatorDatabase,
  type SimulatorTransactionClient,
} from "../../src/modules/simulator/simulator.repository.js";
import { simulateMatch } from "../support/simulated-match.js";

/** Fake Prisma client: records every call; nothing touches a database. */
function fakeDatabase(options: { stateLastSeq?: number | null; balls?: Ball[]; failBallCreate?: Error } = {}) {
  const calls: { op: string; args: unknown[] }[] = [];
  const stateLastSeq = options.stateLastSeq === undefined ? 0 : options.stateLastSeq;
  const tx: SimulatorTransactionClient = {
    match: {
      findUnique: async (args) => {
        calls.push({ op: "match.findUnique", args: [args] });
        return null;
      },
    },
    matchState: {
      updateMany: async (args) => {
        calls.push({ op: "matchState.updateMany", args: [args] });
        return { count: stateLastSeq !== null && args.where.lastSeq === stateLastSeq ? 1 : 0 };
      },
      findUnique: async (args) => {
        calls.push({ op: "matchState.findUnique", args: [args] });
        return stateLastSeq === null ? null : ({ lastSeq: stateLastSeq } as MatchState);
      },
    },
    ball: {
      create: async (args) => {
        calls.push({ op: "ball.create", args: [args] });
        if (options.failBallCreate) throw options.failBallCreate;
        return {};
      },
      findMany: async (args) => {
        calls.push({ op: "ball.findMany", args: [args] });
        return options.balls ?? [];
      },
      findFirst: async (args) => {
        calls.push({ op: "ball.findFirst", args: [args] });
        return null;
      },
    },
    $executeRawUnsafe: async (query) => {
      calls.push({ op: "$executeRawUnsafe", args: [query] });
      return 0;
    },
    $queryRaw: async <T>(query: TemplateStringsArray, ...values: unknown[]) => {
      calls.push({ op: "$queryRaw", args: [query, ...values] });
      return [{ notified: 1 }] as T;
    },
  };
  const db: SimulatorDatabase = {
    match: {
      create: async () => ({}),
      updateMany: async () => ({ count: 1 }),
    },
    matchState: { findUnique: tx.matchState.findUnique },
    ball: { findMany: tx.ball.findMany },
    $queryRaw: tx.$queryRaw,
    $transaction: async (fn) => fn(tx),
  };
  return { db, calls };
}

const MATCH = simulateMatch({ matchId: "m1", seed: 4, deliveries: 3 });
const persistArgs = { matchId: "m1", expectedLastSeq: 0, delivery: MATCH.deliveries[0]!, nextState: MATCH.before[1]! };

describe("persistDelivery: transactional notification", () => {
  it("notifies after the Ball insert, inside the transaction", async () => {
    const { db, calls } = fakeDatabase();
    await createSimulatorRepository(db).persistDelivery(persistArgs);
    expect(calls.map((c) => c.op)).toEqual(["matchState.updateMany", "ball.create", "$queryRaw"]);
  });

  it("sends the payload only as a bind parameter, on the fixed channel", async () => {
    const { db, calls } = fakeDatabase();
    await createSimulatorRepository(db).persistDelivery(persistArgs);
    const [strings, ...values] = calls.at(-1)!.args as [TemplateStringsArray, ...unknown[]];
    expect(strings.join("$1")).toBe(`SELECT 1 AS notified FROM pg_notify('${BALL_NOTIFICATION_CHANNEL}', $1)`);
    expect(values).toEqual(['{"matchId":"m1","seq":1}']);
    expect(strings.join("")).not.toContain("m1"); // no value in the SQL text
  });

  it("builds the payload as exactly {matchId, seq}", () => {
    expect(JSON.parse(ballNotificationPayload("demo", 123))).toEqual({ matchId: "demo", seq: 123 });
    // Quotes and backslashes stay data: JSON-escaped, and bound as a parameter.
    expect(JSON.parse(ballNotificationPayload(`a'b"c\\`, 1))).toEqual({ matchId: `a'b"c\\`, seq: 1 });
  });

  it.each<[string, Parameters<typeof fakeDatabase>[0], string]>([
    ["a stale state", { stateLastSeq: 5 }, "STALE_STATE"],
    ["a missing state", { stateLastSeq: null }, "MATCH_STATE_NOT_FOUND"],
  ])("does not notify on %s", async (_label, options, code) => {
    const { db, calls } = fakeDatabase(options);
    await expect(createSimulatorRepository(db).persistDelivery(persistArgs)).rejects.toMatchObject({ code });
    expect(calls.map((c) => c.op)).not.toContain("$queryRaw");
    expect(calls.map((c) => c.op)).not.toContain("ball.create");
  });

  it("does not notify when the Ball insert fails", async () => {
    const { db, calls } = fakeDatabase({ failBallCreate: new Error("insert failed") });
    await expect(createSimulatorRepository(db).persistDelivery(persistArgs)).rejects.toMatchObject({ code: "DATABASE_ERROR" });
    expect(calls.map((c) => c.op)).toEqual(["matchState.updateMany", "ball.create"]);
  });

  it("rejects a matchId too long for a notification payload before any database work", async () => {
    const longId = "x".repeat(8_000);
    const { db, calls } = fakeDatabase();
    const args = {
      matchId: longId,
      expectedLastSeq: 0,
      delivery: { ...persistArgs.delivery, matchId: longId },
      nextState: { ...persistArgs.nextState, matchId: longId },
    };
    await expect(createSimulatorRepository(db).persistDelivery(args)).rejects.toMatchObject({ code: "INVALID_PERSIST_REQUEST" });
    expect(calls).toEqual([]);
  });
});

describe("loadDeliveriesAfter: arguments and query", () => {
  const rows = MATCH.deliveries.map((d, i) => ({ id: `id-${i}`, createdAt: new Date(), ...toBallCreateData(d) }) as Ball);

  it("queries seq > afterSeq for the match, ascending, with the page limit", async () => {
    const { db, calls } = fakeDatabase({ balls: rows.slice(1) });
    const result = await createSimulatorRepository(db).loadDeliveriesAfter("m1", 1, 2);
    expect(calls).toEqual([
      { op: "ball.findMany", args: [{ where: { matchId: "m1", seq: { gt: 1 } }, orderBy: { seq: "asc" }, take: 2 }] },
    ]);
    expect(result).toEqual(MATCH.deliveries.slice(1));
  });

  it("maps rows through fromBallRecord and rejects a malformed row instead of skipping it", async () => {
    const malformed = { ...rows[0]!, extraType: "PENALTY" as const };
    const { db } = fakeDatabase({ balls: [malformed] });
    await expect(createSimulatorRepository(db).loadDeliveriesAfter("m1", 0, 10)).rejects.toBeInstanceOf(SimulatorStateError);
  });

  it.each<[string, string, number, number]>([
    ["an empty matchId", "", 0, 10],
    ["a negative afterSeq", "m1", -1, 10],
    ["a fractional afterSeq", "m1", 1.5, 10],
    ["an afterSeq above INT4", "m1", INT4_MAX + 1, 10],
    ["a NaN afterSeq", "m1", Number.NaN, 10],
    ["a zero limit", "m1", 0, 0],
    ["a negative limit", "m1", 0, -5],
    ["a fractional limit", "m1", 0, 2.5],
    ["a limit above the maximum page", "m1", 0, MAX_DELIVERY_PAGE_SIZE + 1],
  ])("rejects %s with INVALID_QUERY before any database access", async (_label, matchId, afterSeq, limit) => {
    const { db, calls } = fakeDatabase();
    const error = await createSimulatorRepository(db).loadDeliveriesAfter(matchId, afterSeq, limit).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SimulatorRepositoryError);
    expect((error as SimulatorRepositoryError).code).toBe("INVALID_QUERY");
    expect(calls).toEqual([]);
  });

  it("accepts the boundaries: afterSeq 0 and INT4_MAX, limit 1 and the maximum page", async () => {
    const { db } = fakeDatabase();
    const repo = createSimulatorRepository(db);
    await expect(repo.loadDeliveriesAfter("m1", 0, 1)).resolves.toEqual([]);
    await expect(repo.loadDeliveriesAfter("m1", INT4_MAX, MAX_DELIVERY_PAGE_SIZE)).resolves.toEqual([]);
  });
});

describe("pool exhaustion classification", () => {
  const clientVersion = "6.19.3";
  const p2024 = () => new Prisma.PrismaClientKnownRequestError("Timed out fetching a new connection from the connection pool.", { code: "P2024", clientVersion, meta: { connection_limit: 10, timeout: 10 } });
  const startTimeout = () => new Prisma.PrismaClientKnownRequestError("Transaction API error: Unable to start a transaction in the given time.", { code: "P2028", clientVersion, meta: { error: "Unable to start a transaction in the given time." } });
  const expired = () => new Prisma.PrismaClientKnownRequestError("Transaction API error: Transaction already closed", { code: "P2028", clientVersion, meta: { error: "Transaction already closed: expired." } });
  const MATCH = simulateMatch({ matchId: "m1", seed: 9, deliveries: 3 });
  const persist = { matchId: "m1", expectedLastSeq: 0, delivery: MATCH.deliveries[0]!, nextState: MATCH.before[1]! };

  it.each<[string, () => Error, string]>([
    ["P2024", p2024, "POOL_EXHAUSTED"],
    ["a transaction that could not start in time", startTimeout, "POOL_EXHAUSTED"],
    ["an expired transaction", expired, "DATABASE_ERROR"],
  ])("persistDelivery reports %s as %s", async (_label, error, code) => {
    const { db } = fakeDatabase();
    const failing: SimulatorDatabase = { ...db, $transaction: async () => { throw error(); } };
    await expect(createSimulatorRepository(failing).persistDelivery(persist)).rejects.toMatchObject({ code });
  });

  it.each<[string, () => Error, string]>([
    ["P2024", p2024, "POOL_EXHAUSTED"],
    ["an expired transaction", expired, "DATABASE_ERROR"],
  ])("loadDeliveriesAfter reports %s as %s, keeping the cause", async (_label, error, code) => {
    const { db } = fakeDatabase();
    const cause = error();
    const failing: SimulatorDatabase = { ...db, ball: { findMany: async () => { throw cause; } } };
    const thrown = await createSimulatorRepository(failing).loadDeliveriesAfter("m1", 0, 10).catch((e: unknown) => e);
    expect(thrown).toBeInstanceOf(SimulatorRepositoryError);
    expect(thrown).toMatchObject({ code, cause });
  });
});
