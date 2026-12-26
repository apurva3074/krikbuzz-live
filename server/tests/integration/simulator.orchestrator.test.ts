import pg from "pg";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "../../src/generated/prisma/client.js";
import { applyDelivery } from "../../src/modules/scoring/scoring.engine.js";
import type { Delivery } from "../../src/modules/scoring/scoring.types.js";
import { createDemoRoster, DEMO_INNINGS_CONFIG, DEMO_MATCH_ID } from "../../src/modules/simulator/simulator.config.js";
import { generateDelivery } from "../../src/modules/simulator/simulator.generator.js";
import { nextInningsState } from "../../src/modules/simulator/simulator.innings.js";
import { SIMULATOR_LOCK_KEY, startLeadership } from "../../src/modules/simulator/simulator.leadership.js";
import { toBallCreateData, toMatchStateUpdateData } from "../../src/modules/simulator/simulator.mappers.js";
import {
  createSimulatorOrchestrator,
  type SimulatorOrchestrator,
  type SimulatorStore,
} from "../../src/modules/simulator/simulator.orchestrator.js";
import { createSeededRandom } from "../../src/modules/simulator/simulator.random.js";
import { recoverMatchState } from "../../src/modules/simulator/simulator.recovery.js";
import { createSimulatorRepository, type SimulatorRepository } from "../../src/modules/simulator/simulator.repository.js";
import { prisma, resetDatabase } from "../support/db.js";
import { collectRecoveryHistory } from "../support/recovery-history.js";
import { directTestUrl } from "../support/direct-test-url.js";
import { simulateMatch } from "../support/simulated-match.js";

/**
 * The orchestrator against the real repository and the dedicated TEST
 * database (guarded). Ticks are fast (100 ms) so tests finish quickly; the
 * production cadence (2.5 s) is covered by the unit tests with fake timers.
 */
vi.setConfig({ testTimeout: 90_000 });

const FAST = { tickIntervalMs: 100, retryBaseDelayMs: 100, retryMaxDelayMs: 500 };
const repo = createSimulatorRepository(prisma);

interface Running {
  orchestrator: SimulatorOrchestrator;
  stop: () => Promise<void>;
  logs: string[];
}

function startRun(store: SimulatorStore, seed: number): Running {
  const logs: string[] = [];
  const orchestrator = createSimulatorOrchestrator({
    repository: store,
    random: createSeededRandom(seed),
    timing: FAST,
    log: (line) => logs.push(line),
  });
  const controller = new AbortController();
  const done = orchestrator.run(controller.signal);
  return {
    orchestrator,
    logs,
    stop: async () => {
      controller.abort();
      await done;
    },
  };
}

async function waitFor(predicate: () => boolean | Promise<boolean>, timeoutMs: number, what: string): Promise<void> {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`timed out after ${timeoutMs} ms waiting for ${what}`);
}

const ballCount = () => prisma.ball.count({ where: { matchId: DEMO_MATCH_ID } });

async function expectConsistentHistory(): Promise<Delivery[]> {
  const snapshot = await collectRecoveryHistory(repo, DEMO_MATCH_ID);
  expect(snapshot).not.toBeNull();
  expect(snapshot!.deliveries.map((d) => d.seq)).toEqual(snapshot!.deliveries.map((_, i) => i + 1));
  expect(recoverMatchState(snapshot!).status).toBe("consistent");
  return snapshot!.deliveries;
}

beforeEach(async () => {
  await resetDatabase();
});

afterAll(async () => {
  await resetDatabase();
  await prisma.$disconnect();
});

describe("simulator orchestrator with PostgreSQL", () => {
  it("creates the demo match on an empty database, marks it LIVE and persists ticks", async () => {
    const run = startRun(repo, 1);
    await waitFor(async () => (await ballCount()) >= 3, 30_000, "three persisted balls");
    await run.stop();

    expect(await prisma.match.findMany()).toEqual([expect.objectContaining({ id: "demo", status: "LIVE" })]);
    const deliveries = await expectConsistentHistory();
    expect(run.orchestrator.state!.lastSeq).toBe(deliveries.length);
    expect(run.orchestrator.status).toBe("stopped");
  });

  it("resumes a persisted match after a restart without creating another or breaking seq", async () => {
    const first = startRun(repo, 2);
    await waitFor(async () => (await ballCount()) >= 3, 30_000, "first run's balls");
    await first.stop();
    const stoppedAt = await ballCount();

    const second = startRun(repo, 3);
    await waitFor(async () => (await ballCount()) >= stoppedAt + 3, 30_000, "second run's balls");
    await second.stop();

    expect(second.logs.some((l) => l.includes(`recovered "demo" from ${stoppedAt} balls`))).toBe(true);
    expect(await prisma.match.count()).toBe(1);
    await expectConsistentHistory();
  });

  it("resumes a long persisted history mid-innings and keeps the full history consistent", async () => {
    // A first innings written earlier (directly), then resumed by the orchestrator.
    const match = simulateMatch({ matchId: DEMO_MATCH_ID, seed: 4, deliveries: 60 });
    await prisma.match.create({
      data: { id: DEMO_MATCH_ID, name: "Demo", state: { create: toMatchStateUpdateData(match.current, DEMO_INNINGS_CONFIG) } },
    });
    await prisma.ball.createMany({ data: match.deliveries.map(toBallCreateData) });

    const run = startRun(repo, 5);
    await waitFor(async () => (await ballCount()) >= 63, 30_000, "resumed balls");
    await run.stop();
    const deliveries = await expectConsistentHistory();
    expect(deliveries.slice(0, 60)).toEqual(match.deliveries); // history untouched
  });

  it("refuses to start on inconsistent history and writes nothing", async () => {
    await repo.createMatchWithState({ matchId: DEMO_MATCH_ID, name: "Demo" });
    const match = simulateMatch({ matchId: DEMO_MATCH_ID, seed: 6, deliveries: 2 });
    // A stray ball MatchState (lastSeq 0) does not account for.
    await prisma.ball.create({ data: toBallCreateData(match.deliveries[0]!) });

    const run = startRun(repo, 7);
    await waitFor(() => run.orchestrator.status === "halted", 30_000, "the orchestrator to halt");
    await new Promise((resolve) => setTimeout(resolve, 500)); // several tick intervals
    await run.stop();

    expect(run.orchestrator.haltReason).toMatch(/STATE_MISMATCH/);
    expect(await ballCount()).toBe(1);
    expect((await prisma.matchState.findUniqueOrThrow({ where: { matchId: DEMO_MATCH_ID } })).lastSeq).toBe(0);
    expect((await prisma.match.findUniqueOrThrow({ where: { id: DEMO_MATCH_ID } })).status).toBe("UPCOMING");
  });

  it("does not overwrite a concurrent writer's delivery (real STALE_STATE from PostgreSQL)", async () => {
    const rogueClient = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL });
    const rogue = createSimulatorRepository(rogueClient);
    const rogueRandom = createSeededRandom(999);
    let rogueBall: Delivery | undefined;
    let persists = 0;
    // Before the orchestrator's 3rd write, another writer commits the next ball.
    const store: SimulatorStore = {
      readRecoveryHistory: (id, visitor) => repo.readRecoveryHistory(id, visitor),
      createMatchWithState: (p) => repo.createMatchWithState(p),
      assignMatchTeams: (id, t) => repo.assignMatchTeams(id, t),
      updateMatchStatus: (id, s) => repo.updateMatchStatus(id, s),
      persistDelivery: async (params) => {
        persists += 1;
        if (persists === 3) rogueBall = await rogueWrites(rogue, rogueRandom);
        return repo.persistDelivery(params);
      },
    };
    try {
      const run = startRun(store, 8);
      await waitFor(async () => (await ballCount()) >= 5, 30_000, "balls after the conflict");
      await run.stop();

      expect(rogueBall).toBeDefined();
      expect(run.logs.some((l) => l.includes(`stale state at seq ${rogueBall!.seq - 1}`))).toBe(true);
      const deliveries = await expectConsistentHistory();
      expect(deliveries[rogueBall!.seq - 1]).toEqual(rogueBall); // the other writer's ball survives
    } finally {
      await rogueClient.$disconnect();
    }
  });

  it("retries after a failed persist by reloading, without duplicating or skipping a seq", async () => {
    let persists = 0;
    const store: SimulatorStore = {
      readRecoveryHistory: (id, visitor) => repo.readRecoveryHistory(id, visitor),
      createMatchWithState: (p) => repo.createMatchWithState(p),
      assignMatchTeams: (id, t) => repo.assignMatchTeams(id, t),
      updateMatchStatus: (id, s) => repo.updateMatchStatus(id, s),
      persistDelivery: async (params) => {
        persists += 1;
        if (persists === 2) {
          // The write commits, but the caller sees an error (lost acknowledgement).
          await repo.persistDelivery(params);
          throw new Error("connection reset after commit");
        }
        return repo.persistDelivery(params);
      },
    };
    const run = startRun(store, 9);
    await waitFor(async () => (await ballCount()) >= 5, 30_000, "balls after the failure");
    await run.stop();

    expect(run.logs.some((l) => l.includes("reloading in"))).toBe(true);
    await expectConsistentHistory();
  });
});

/** Another writer: reads the state and commits the next delivery itself. */
async function rogueWrites(rogue: SimulatorRepository, random: () => number): Promise<Delivery> {
  const loaded = (await rogue.loadState(DEMO_MATCH_ID))!;
  const s = loaded.state;
  const input = generateDelivery(s, { config: DEMO_INNINGS_CONFIG, roster: createDemoRoster(s.innings), random });
  const { state: applied, delivery } = applyDelivery(s, input, DEMO_INNINGS_CONFIG);
  const next = applied.isCompleted ? nextInningsState(applied, DEMO_INNINGS_CONFIG) : applied;
  await rogue.persistDelivery({ matchId: DEMO_MATCH_ID, expectedLastSeq: s.lastSeq, delivery, nextState: next });
  return delivery;
}

describe("simulator orchestrator under real leadership", () => {
  it("simulates only while leader, stops on stop(), and resumes after the backend is terminated", async () => {
    const lockKey = SIMULATOR_LOCK_KEY - 20_000n;
    const logs: string[] = [];
    const orchestrator = createSimulatorOrchestrator({
      repository: repo,
      random: createSeededRandom(10),
      timing: FAST,
      log: (line) => logs.push(line),
    });
    const directUrl = directTestUrl();
    const leadership = startLeadership({
      connectionString: directUrl,
      lockKey,
      name: "orchestrator-e2e",
      onLeader: (signal) => orchestrator.run(signal),
      log: (line) => logs.push(line),
    });
    const admin = new pg.Client({ connectionString: directUrl, application_name: "krikbuzz-orchestrator-test-admin" });
    admin.on("error", () => {});
    try {
      await admin.connect();
      await waitFor(async () => (await ballCount()) >= 2, 30_000, "balls while leader");

      // Lose leadership: the orchestrator's signal aborts, then a new term recovers and continues.
      await admin.query(
        `SELECT pg_terminate_backend(pid) FROM pg_locks
          WHERE locktype = 'advisory' AND granted AND objsubid = 1
            AND classid = $1::bigint::oid AND objid = $2::bigint::oid`,
        [(lockKey >> 32n).toString(), (lockKey & 0xffffffffn).toString()],
      );
      await waitFor(() => logs.filter((l) => l.includes("leadership acquired")).length >= 2, 30_000, "a second term");
      const afterRegain = await ballCount();
      await waitFor(async () => (await ballCount()) >= afterRegain + 2, 30_000, "balls in the second term");

      await leadership.stop();
      expect(orchestrator.status).toBe("stopped");
      const atStop = await ballCount();
      await new Promise((resolve) => setTimeout(resolve, 600)); // six tick intervals
      expect(await ballCount()).toBe(atStop); // nothing runs after stop
      await expectConsistentHistory();
    } finally {
      await leadership.stop();
      await admin.end().catch(() => {});
    }
  });
});
