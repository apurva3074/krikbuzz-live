import { describe, expect, it } from "vitest";
import type { MatchState } from "../../src/generated/prisma/client.js";
import { endsOver, settlePredictionsForBall, type SettlementClient } from "../../src/modules/predictions/predictions.settlement.js";
import { toBallCreateData } from "../../src/modules/simulator/simulator.mappers.js";
import {
  BALL_NOTIFICATION_CHANNEL,
  createSimulatorRepository,
  LEADERBOARD_NOTIFICATION_CHANNEL,
  type SimulatorDatabase,
  type SimulatorTransactionClient,
} from "../../src/modules/simulator/simulator.repository.js";
import { simulateMatch } from "../support/simulated-match.js";

/** Records every raw statement; answers the over-runs query and the two UPDATEs. */
function fakeSettlementClient(options: { runs?: number; settled?: number; voided?: number } = {}) {
  const statements: { sql: string; values: unknown[] }[] = [];
  const client: SettlementClient = {
    $queryRaw: async <T>(query: TemplateStringsArray, ...values: unknown[]) => {
      const sql = query.join("$?").replace(/\s+/g, " ").trim();
      statements.push({ sql, values });
      if (sql.includes('SUM(b."totalRuns")')) return [{ runs: options.runs ?? 0 }] as T;
      if (sql.includes("'SETTLED'")) return Array.from({ length: options.settled ?? 0 }, (_, i) => ({ id: `s${i}` })) as T;
      if (sql.includes("'VOID'")) return Array.from({ length: options.voided ?? 0 }, (_, i) => ({ id: `v${i}` })) as T;
      return [{ notified: 1 }] as T;
    },
  };
  return { client, statements };
}

const ball = (overrides: Partial<Parameters<typeof settlePredictionsForBall>[1]> = {}) => ({
  matchId: "m1",
  loopNo: 2,
  innings: 1,
  over: 3,
  isLegal: true,
  legalBallsAfter: 24,
  ...overrides,
});

describe("endsOver", () => {
  it.each([
    [{ isLegal: true, legalBallsAfter: 6 }, true],
    [{ isLegal: true, legalBallsAfter: 120 }, true],
    [{ isLegal: true, legalBallsAfter: 5 }, false],
    [{ isLegal: false, legalBallsAfter: 6 }, false], // a wide after the sixth legal ball
    [{ isLegal: true, legalBallsAfter: 0 }, false],
  ])("%o → %s", (input, expected) => {
    expect(endsOver(input)).toBe(expected);
  });
});

describe("settlePredictionsForBall", () => {
  it("reads and writes nothing for a ball that ends neither its over nor its innings", async () => {
    const { client, statements } = fakeSettlementClient();
    await expect(settlePredictionsForBall(client, ball({ legalBallsAfter: 23 }), false)).resolves.toEqual({
      settledOver: null,
      settled: 0,
      voided: 0,
    });
    expect(statements).toEqual([]);
  });

  it("settles the over with its runs (extras included) and per-bucket points as bind parameters", async () => {
    const { client, statements } = fakeSettlementClient({ runs: 6, settled: 2 });
    const result = await settlePredictionsForBall(client, ball(), false);
    expect(result).toEqual({ settledOver: { loopNo: 2, innings: 1, over: 3, runs: 6 }, settled: 2, voided: 0 });
    expect(statements).toHaveLength(2);
    expect(statements[0]!.values).toEqual(["m1", 2, 1, 3]);
    // runs, then the points for 0-5 / 6-10 / 11+ at 6 runs, then the over's key.
    expect(statements[1]!.values).toEqual([6, 3, 10, 3, "m1", 2, 1, 3]);
    expect(statements[1]!.sql).toContain(`p."status" = 'PENDING'`);
    for (const { sql } of statements) expect(sql).not.toContain("m1");
  });

  it("at an innings end mid-over, settles the partial over and voids every later over", async () => {
    const { client, statements } = fakeSettlementClient({ runs: 4, settled: 1, voided: 3 });
    const result = await settlePredictionsForBall(client, ball({ legalBallsAfter: 22 }), true);
    expect(result).toEqual({ settledOver: { loopNo: 2, innings: 1, over: 3, runs: 4 }, settled: 1, voided: 3 });
    expect(statements[2]!.sql).toContain(`"status" = 'VOID'`);
    expect(statements[2]!.sql).toContain(`p."over" > $?`);
    expect(statements[2]!.values).toEqual(["m1", 2, 1, 3]);
  });
});

describe("persistDelivery: settlement inside the ball transaction", () => {
  const MATCH = simulateMatch({ matchId: "m1", seed: 4, deliveries: 40 });
  const overEnd = MATCH.deliveries.findIndex((d) => endsOver(toBallCreateData(d)));

  function fakeDatabase(settledRows: number) {
    const ops: string[] = [];
    const tx: SimulatorTransactionClient = {
      match: { findUnique: async () => null },
      matchState: {
        updateMany: async () => {
          ops.push("lock+update MatchState");
          return { count: 1 };
        },
        findUnique: async () => ({ lastSeq: 0 }) as MatchState,
      },
      ball: {
        create: async () => {
          ops.push("insert Ball");
          return {};
        },
        findMany: async () => [],
        findFirst: async () => null,
      },
      $executeRawUnsafe: async () => 0,
      $queryRaw: async <T>(query: TemplateStringsArray) => {
        const sql = query.join("$?");
        if (sql.includes("SUM(")) ops.push("sum over runs");
        else if (sql.includes("'SETTLED'")) ops.push("settle");
        else if (sql.includes(`pg_notify('${BALL_NOTIFICATION_CHANNEL}'`)) ops.push("notify ball");
        else if (sql.includes(`pg_notify('${LEADERBOARD_NOTIFICATION_CHANNEL}'`)) ops.push("notify leaderboard");
        else ops.push(sql);
        if (sql.includes("SUM(")) return [{ runs: 7 }] as T;
        if (sql.includes("'SETTLED'")) return Array.from({ length: settledRows }, () => ({ id: "p" })) as T;
        return [{ notified: 1 }] as T;
      },
    };
    const db = { $transaction: async (fn: (t: SimulatorTransactionClient) => Promise<unknown>) => fn(tx) } as unknown as SimulatorDatabase;
    return { db, ops };
  }

  it("settles after the Ball insert and notifies the leaderboard after the ball", async () => {
    expect(overEnd).toBeGreaterThan(0);
    const { db, ops } = fakeDatabase(2);
    const delivery = MATCH.deliveries[overEnd]!;
    await createSimulatorRepository(db).persistDelivery({
      matchId: "m1",
      expectedLastSeq: delivery.seq - 1,
      delivery,
      nextState: MATCH.before[overEnd + 1]!,
    });
    expect(ops).toEqual(["lock+update MatchState", "insert Ball", "sum over runs", "settle", "notify ball", "notify leaderboard"]);
  });

  it("sends no leaderboard notification when nothing was settled", async () => {
    const { db, ops } = fakeDatabase(0);
    const delivery = MATCH.deliveries[overEnd]!;
    await createSimulatorRepository(db).persistDelivery({
      matchId: "m1",
      expectedLastSeq: delivery.seq - 1,
      delivery,
      nextState: MATCH.before[overEnd + 1]!,
    });
    expect(ops).toEqual(["lock+update MatchState", "insert Ball", "sum over runs", "settle", "notify ball"]);
  });

  it("keeps the notify literals equal to the exported channel names", () => {
    expect(BALL_NOTIFICATION_CHANNEL).toBe("krikbuzz_ball");
    expect(LEADERBOARD_NOTIFICATION_CHANNEL).toBe("krikbuzz_leaderboard");
  });
});
