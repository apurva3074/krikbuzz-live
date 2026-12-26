import pg from "pg";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "../../src/generated/prisma/client.js";
import { resolvePool } from "../../src/lib/databasePool.js";
import { disconnectDatabases } from "../../src/lib/prisma.js";
import type { Delivery, InningsState } from "../../src/modules/scoring/scoring.types.js";
import { DEMO_INNINGS_CONFIG, DEMO_MATCH_ID } from "../../src/modules/simulator/simulator.config.js";
import { SimulatorRepositoryError } from "../../src/modules/simulator/simulator.errors.js";
import { toBallCreateData, toMatchStateCreateData } from "../../src/modules/simulator/simulator.mappers.js";
import { createSimulatorOrchestrator, type SimulatorStore } from "../../src/modules/simulator/simulator.orchestrator.js";
import { createHistoryVerifier, type StartupRecoveryResult } from "../../src/modules/simulator/simulator.recovery.js";
import {
  createSimulatorRepository,
  RECOVERY_PAGE_SIZE,
  type SimulatorDatabase,
  type SimulatorRepository,
} from "../../src/modules/simulator/simulator.repository.js";
import { prisma, resetDatabase } from "../support/db.js";
import { directTestUrl } from "../support/direct-test-url.js";
import { simulateMatch } from "../support/simulated-match.js";

/**
 * Paginated recovery (M3b A1/A2) on the dedicated TEST database (guarded):
 * the single-statement head and keyset pages inside one REPEATABLE READ,
 * READ ONLY transaction, over histories longer than one page.
 */
vi.setConfig({ testTimeout: 120_000 });

const MATCH = simulateMatch({ matchId: DEMO_MATCH_ID, seed: 61, deliveries: 2_600 });
const repo = createSimulatorRepository(prisma);
const clients: PrismaClient[] = [];

const stateAfter = (count: number): InningsState => (count < MATCH.deliveries.length ? MATCH.before[count]! : MATCH.current);

/** Inserts a match with exactly these balls and this MatchState (rows built with persistDelivery's mappers). */
async function insertHistory(deliveries: readonly Delivery[], state: InningsState): Promise<void> {
  const rows = deliveries.map(toBallCreateData);
  const batches = [];
  for (let i = 0; i < rows.length; i += 500) batches.push(prisma.ball.createMany({ data: rows.slice(i, i + 500) }));
  await prisma.$transaction([
    prisma.match.create({ data: { id: DEMO_MATCH_ID, name: "Recovery IT" } }),
    ...batches,
    prisma.matchState.create({ data: toMatchStateCreateData(state, DEMO_INNINGS_CONFIG) }),
  ]);
}
const seedHistory = (count: number) => insertHistory(MATCH.deliveries.slice(0, count), stateAfter(count));

/** Recovers through the paged read, as the orchestrator does; records the page sizes. */
async function recoverPaged(repository: Pick<SimulatorRepository, "readRecoveryHistory">, pageSizes: number[] = []): Promise<StartupRecoveryResult | null> {
  let verifier: ReturnType<typeof createHistoryVerifier> | null = null;
  const read = await repository.readRecoveryHistory(DEMO_MATCH_ID, {
    start: (persisted) => {
      verifier = createHistoryVerifier(persisted);
    },
    page: (deliveries) => {
      pageSizes.push(deliveries.length);
      return verifier!.addPage(deliveries);
    },
  });
  return read === null ? null : verifier!.finish();
}

/** The repository on the shared client, recording every operation and its arguments in order. */
function observedRepository(onOperation?: (operation: string, index: number) => Promise<void> | void) {
  const operations: { name: string; take?: number }[] = [];
  let transactions = 0;
  const observed = prisma.$extends({
    query: {
      async $allOperations({ operation, model, args, query }) {
        const index = operations.push({ name: model ? `${model}.${operation}` : operation, take: (args as { take?: number } | undefined)?.take }) - 1;
        const result = await query(args);
        await onOperation?.(model ? `${model}.${operation}` : operation, index);
        return result;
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
  return { repository: createSimulatorRepository(db), operations, transactions: () => transactions };
}

const failureCode = (result: StartupRecoveryResult | null) => (result?.status === "failed" ? result.failure.code : result?.status);

beforeEach(async () => {
  await resetDatabase();
});

afterEach(async () => {
  await disconnectDatabases(clients.splice(0));
});

afterAll(async () => {
  await resetDatabase();
  await prisma.$disconnect();
});

describe("paged recovery read", () => {
  it("reads the head, then keyset pages of at most 1000 balls, in ONE transaction", async () => {
    await seedHistory(2_500);
    const { repository, operations, transactions } = observedRepository();
    const pages: number[] = [];
    expect(await recoverPaged(repository, pages)).toEqual({ status: "consistent", state: stateAfter(2_500), config: DEMO_INNINGS_CONFIG });

    expect(RECOVERY_PAGE_SIZE).toBe(1_000);
    expect(pages).toEqual([1_000, 1_000, 500]);
    expect(transactions()).toBe(1);
    expect(operations.map((o) => o.name)).toEqual(["$executeRawUnsafe", "$queryRaw", "Ball.findMany", "Ball.findMany", "Ball.findMany"]);
    expect(operations.filter((o) => o.name === "Ball.findMany").every((o) => o.take === 1_000)).toBe(true);
  });

  it("ends exactly on a full page with one more (empty) page read", async () => {
    await seedHistory(2_000);
    const { repository, operations } = observedRepository();
    const pages: number[] = [];
    expect(failureCode(await recoverPaged(repository, pages))).toBe("consistent");
    expect(pages).toEqual([1_000, 1_000]);
    expect(operations.filter((o) => o.name === "Ball.findMany")).toHaveLength(3);
  });

  it("sees one consistent view across all pages while balls commit between them", async () => {
    await seedHistory(2_500);
    let committed = 0;
    // After the first page, commit balls 2501 and 2502 on another connection.
    const { repository } = observedRepository(async (name) => {
      if (name === "Ball.findMany" && committed === 0) {
        for (const seq of [2_501, 2_502]) {
          await repo.persistDelivery({ matchId: DEMO_MATCH_ID, expectedLastSeq: seq - 1, delivery: MATCH.deliveries[seq - 1]!, nextState: stateAfter(seq) });
          committed += 1;
        }
      }
    });
    const pages: number[] = [];
    expect(await recoverPaged(repository, pages)).toEqual({ status: "consistent", state: stateAfter(2_500), config: DEMO_INNINGS_CONFIG });
    expect(committed).toBe(2);
    expect(pages).toEqual([1_000, 1_000, 500]); // the new balls are invisible to later pages
    expect(await recoverPaged(repo)).toEqual({ status: "consistent", state: stateAfter(2_502), config: DEMO_INNINGS_CONFIG });
  });

  it("runs every page in a read-only transaction", async () => {
    await seedHistory(1_500);
    let writeCode: string | undefined;
    const observing: SimulatorDatabase = {
      match: prisma.match,
      matchState: prisma.matchState,
      ball: prisma.ball,
      $queryRaw: (query, ...values) => prisma.$queryRaw(query, ...values),
      $transaction: (fn, options) =>
        prisma.$transaction(async (tx) => {
          let pagesRead = 0;
          return fn({
            ...tx,
            ball: {
              ...tx.ball,
              findMany: async (args: Parameters<typeof tx.ball.findMany>[0]) => {
                const rows = await tx.ball.findMany(args);
                pagesRead += 1;
                if (pagesRead === 2) {
                  // On the second page, try to write through the same transaction.
                  writeCode = await tx.$executeRawUnsafe(`UPDATE "Match" SET "name" = 'written' WHERE "id" = '${DEMO_MATCH_ID}'`).then(
                    () => "no error",
                    (error: { meta?: { code?: string } }) => error.meta?.code,
                  );
                }
                return rows;
              },
            },
          } as never);
        }, options),
    };
    await recoverPaged(createSimulatorRepository(observing)).catch(() => undefined);
    expect(writeCode).toBe("25006"); // read_only_sql_transaction
    expect((await prisma.match.findUniqueOrThrow({ where: { id: DEMO_MATCH_ID } })).name).toBe("Recovery IT");
  });
});

describe("corruption detected across pages", () => {
  const firstEnd = MATCH.inningsEnds[0]!; // index of the ball ending the first innings

  it.each<[string, () => Promise<void>, string]>([
    ["a missing ball in a later page", () => insertHistory(MATCH.deliveries.slice(0, 1_500).filter((d) => d.seq !== 1_001), stateAfter(1_500)), "SEQUENCE_GAP"],
    ["a missing first ball", () => insertHistory(MATCH.deliveries.slice(1, 1_200), stateAfter(1_200)), "SEQUENCE_GAP"],
    ["an extra row beyond lastSeq", () => insertHistory(MATCH.deliveries.slice(0, 1_501), stateAfter(1_500)), "STATE_MISMATCH"],
    ["a missing latest ball", () => insertHistory(MATCH.deliveries.slice(0, 1_499), stateAfter(1_500)), "STATE_MISMATCH"],
    ["wrong totals on a ball in a later page", () => insertHistory(MATCH.deliveries.slice(0, 1_500).map((d) => (d.seq === 1_200 ? { ...d, runsAfter: d.runsAfter + 3 } : d)), stateAfter(1_500)), "DELIVERY_TOTALS_MISMATCH"],
    ["an invalid innings transition", () => insertHistory(MATCH.deliveries.slice(0, 1_500).map((d, i) => (i === firstEnd + 1 ? { ...d, innings: 1 } : d)), stateAfter(1_500)), "REPLAY_REJECTED"],
    ["a wrong persisted state field", async () => {
      await seedHistory(1_200);
      await prisma.$executeRawUnsafe(`UPDATE "MatchState" SET "runs" = "runs" + 1 WHERE "matchId" = '${DEMO_MATCH_ID}'`);
    }, "STATE_MISMATCH"],
    ["a configuration mismatch", async () => {
      await seedHistory(1_200);
      await prisma.$executeRawUnsafe(`UPDATE "MatchState" SET "maxWickets" = "maxWickets" + 1 WHERE "matchId" = '${DEMO_MATCH_ID}'`);
    }, "CONFIG_MISMATCH"],
  ])("detects %s", async (_label, seed, code) => {
    await seed();
    expect(failureCode(await recoverPaged(repo))).toBe(code);
  });

  it("never stores a duplicate seq (the database refuses it), so a duplicate can never reach recovery", async () => {
    await seedHistory(1_100);
    const duplicate = prisma.ball.create({ data: toBallCreateData(MATCH.deliveries[500]!) });
    await expect(duplicate).rejects.toMatchObject({ code: "P2002" });
  });

  it("stops reading pages at the first failure", async () => {
    await insertHistory(MATCH.deliveries.slice(0, 2_500).filter((d) => d.seq !== 1_001), stateAfter(2_500));
    const { repository, operations } = observedRepository();
    const pages: number[] = [];
    expect(failureCode(await recoverPaged(repository, pages))).toBe("SEQUENCE_GAP");
    expect(pages).toEqual([1_000, 1_000]); // the gap is in the second page; the third is never read
    expect(operations.filter((o) => o.name === "Ball.findMany")).toHaveLength(2);
  });
});

describe("cancellation and transaction cleanup", () => {
  /** A client with one pooled connection, tagged so its server connection is visible. */
  function singleConnectionClient(tag: string): PrismaClient {
    const url = new URL(directTestUrl());
    url.searchParams.set("application_name", tag);
    const client = new PrismaClient({ datasourceUrl: resolvePool(url.toString(), { connectionLimit: 1, poolTimeoutSeconds: 5, fixedSize: true }).url });
    clients.push(client);
    return client;
  }

  async function connectionStates(tag: string): Promise<string[]> {
    const watcher = new pg.Client({ connectionString: directTestUrl() });
    await watcher.connect();
    try {
      return (await watcher.query("SELECT state FROM pg_stat_activity WHERE application_name = $1", [tag])).rows.map((r) => r.state as string);
    } finally {
      await watcher.end();
    }
  }

  it.each([
    ["the visitor stops the read", "stop"],
    ["the visitor throws", "throw"],
  ] as const)("ends the transaction and frees the connection when %s", async (_label, how) => {
    await seedHistory(2_500);
    const tag = `m3b-cleanup-${how}-${Date.now()}`;
    const client = singleConnectionClient(tag);
    const repository = createSimulatorRepository(client);
    const thrown = new Error("cancelled by the test");
    let pages = 0;
    const read = repository.readRecoveryHistory(DEMO_MATCH_ID, {
      start: () => {},
      page: () => {
        pages += 1;
        if (how === "throw") throw thrown;
        return false;
      },
    });
    if (how === "throw") await expect(read).rejects.toBe(thrown); // rethrown unchanged
    else expect(await read).toBe("read");
    expect(pages).toBe(1);

    // The only connection is free again at once, and not left inside a transaction.
    const startedAt = Date.now();
    await client.$queryRawUnsafe("SELECT 1 AS one");
    expect(Date.now() - startedAt).toBeLessThan(2_000);
    expect(await connectionStates(tag)).not.toContain("idle in transaction");
  });

  it("stops the orchestrator after the page during which leadership was lost, writing nothing", async () => {
    await seedHistory(2_500);
    const controller = new AbortController();
    const pages: number[] = [];
    const store: SimulatorStore = {
      readRecoveryHistory: (id, visitor) =>
        repo.readRecoveryHistory(id, {
          start: (persisted) => visitor.start(persisted),
          page: (deliveries) => {
            pages.push(deliveries.length);
            const more = visitor.page(deliveries);
            if (pages.length === 1) controller.abort(); // lost while the first page was verified
            return more;
          },
        }),
      createMatchWithState: (p) => repo.createMatchWithState(p),
      assignMatchTeams: (id, t) => repo.assignMatchTeams(id, t),
      updateMatchStatus: (id, s) => repo.updateMatchStatus(id, s),
      persistDelivery: (p) => repo.persistDelivery(p),
    };
    const logs: string[] = [];
    const orchestrator = createSimulatorOrchestrator({ repository: store, random: Math.random, log: (line) => logs.push(line) });
    await orchestrator.run(controller.signal);

    expect(pages).toEqual([1_000, 1_000]); // the second page was refused at once; the third was never read
    expect(orchestrator.status).toBe("stopped");
    expect(orchestrator.haltReason).toBeNull();
    expect(logs.some((l) => l.includes("leadership lost during recovery after loading the snapshot"))).toBe(true);
    expect((await prisma.matchState.findUniqueOrThrow({ where: { matchId: DEMO_MATCH_ID } })).lastSeq).toBe(2_500);
    expect((await prisma.match.findUniqueOrThrow({ where: { id: DEMO_MATCH_ID } })).status).toBe("UPCOMING");
    expect(await prisma.ball.count({ where: { matchId: DEMO_MATCH_ID } })).toBe(2_500);
  });

  it("reports a missing MatchState for orphan balls without reading them, in the same transaction as before", async () => {
    await prisma.match.create({ data: { id: DEMO_MATCH_ID, name: "Orphans" } });
    await prisma.ball.createMany({ data: MATCH.deliveries.slice(0, 1_200).map(toBallCreateData) });
    const { repository, operations } = observedRepository();
    const error = await recoverPaged(repository).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SimulatorRepositoryError);
    expect(error).toMatchObject({ code: "MATCH_STATE_NOT_FOUND" });
    expect((error as Error).message).toContain("1200 Ball rows");
    expect(operations.map((o) => o.name)).toEqual(["$executeRawUnsafe", "$queryRaw"]);
  });
});
