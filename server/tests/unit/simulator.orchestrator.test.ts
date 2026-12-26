import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyDelivery } from "../../src/modules/scoring/scoring.engine.js";
import type { Delivery, InningsState } from "../../src/modules/scoring/scoring.types.js";
import { createDemoRoster, DEMO_INNINGS_CONFIG, DEMO_MATCH_ID } from "../../src/modules/simulator/simulator.config.js";
import { SimulatorRepositoryError } from "../../src/modules/simulator/simulator.errors.js";
import { generateDelivery } from "../../src/modules/simulator/simulator.generator.js";
import { nextInningsState } from "../../src/modules/simulator/simulator.innings.js";
import {
  createSimulatorOrchestrator,
  MAX_PENDING_MANUAL_DELIVERIES,
  type OrchestratorTiming,
  SimulatorCommandError,
  type SimulatorOrchestrator,
  type SimulatorStore,
} from "../../src/modules/simulator/simulator.orchestrator.js";
import { createSeededRandom } from "../../src/modules/simulator/simulator.random.js";
import { recoverMatchState } from "../../src/modules/simulator/simulator.recovery.js";
import type { RandomFn } from "../../src/modules/simulator/simulator.types.js";
import { MemorySimulatorStore } from "../support/memory-simulator-store.js";
import { simulateMatch } from "../support/simulated-match.js";

const config = DEMO_INNINGS_CONFIG;
const TICK = 2_500;

interface Running {
  orchestrator: SimulatorOrchestrator;
  controller: AbortController;
  done: Promise<void>;
  logs: string[];
  randomCalls: () => number;
}

function startRun(
  store: MemorySimulatorStore,
  options: { seed?: number; timing?: Partial<OrchestratorTiming>; random?: RandomFn; retryRandom?: () => number } = {},
): Running {
  const logs: string[] = [];
  const seeded = options.random ?? createSeededRandom(options.seed ?? 42);
  let calls = 0;
  const random: RandomFn = () => {
    calls += 1;
    return seeded();
  };
  const orchestrator = createSimulatorOrchestrator({
    repository: store,
    random,
    timing: options.timing,
    retryRandom: options.retryRandom,
    log: (line) => logs.push(line),
  });
  const controller = new AbortController();
  const done = orchestrator.run(controller.signal);
  return { orchestrator, controller, done, logs, randomCalls: () => calls };
}

async function stop(run: Running): Promise<void> {
  run.controller.abort();
  // Let a persist that is still in flight in the fake store complete.
  await vi.runOnlyPendingTimersAsync();
  await run.done;
}

/** A competing writer that commits the next delivery straight into the store. */
function otherWriterCommits(store: MemorySimulatorStore, random: RandomFn): Delivery {
  const s = store.state!;
  const input = generateDelivery(s, { config, roster: createDemoRoster(s.innings), random });
  const { state: applied, delivery } = applyDelivery(s, input, config);
  const next = applied.isCompleted ? nextInningsState(applied, config) : applied;
  store.apply({ matchId: s.matchId, expectedLastSeq: s.lastSeq, delivery, nextState: next });
  return delivery;
}

function expectContinuousHistory(store: MemorySimulatorStore): void {
  expect(store.balls.map((b) => b.seq)).toEqual(store.balls.map((_, i) => i + 1));
  const snapshot = { persisted: { state: store.state!, config }, deliveries: store.balls };
  expect(recoverMatchState(snapshot).status).toBe("consistent");
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

/** A previously persisted demo match: `count` deliveries and the state after them. */
function persistedMatch(count: number): { state: InningsState; deliveries: Delivery[] } {
  const match = simulateMatch({ matchId: DEMO_MATCH_ID, seed: 3, deliveries: count });
  return { state: match.current, deliveries: match.deliveries };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("startup and recovery", () => {
  it("creates the demo match on an empty database, then delivers one ball per tick", async () => {
    const store = new MemorySimulatorStore();
    const run = startRun(store);
    await vi.advanceTimersByTimeAsync(0);

    expect(store.calls.create).toBe(1);
    expect(store.status).toBe("LIVE"); // marked LIVE only after a successful start
    expect(run.orchestrator.status).toBe("running");
    expect(run.orchestrator.state).toMatchObject({ matchId: "demo", loopNo: 1, innings: 1, lastSeq: 0 });
    expect(store.balls).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(TICK);
    expect(store.balls.map((b) => b.seq)).toEqual([1]);
    await stop(run);
  });

  it("resumes a previously persisted match from its state, without creating another", async () => {
    const { state, deliveries } = persistedMatch(40);
    const store = new MemorySimulatorStore().seed(state, deliveries);
    const run = startRun(store);
    await vi.advanceTimersByTimeAsync(0);

    expect(store.calls.create).toBe(0);
    expect(run.orchestrator.state).toEqual(state);
    await vi.advanceTimersByTimeAsync(TICK);
    expect(store.balls.at(-1)!.seq).toBe(41);
    await stop(run);
    expectContinuousHistory(store);
  });

  it("recovers after a simulated restart and continues the same history", async () => {
    const store = new MemorySimulatorStore();
    const first = startRun(store, { seed: 1 });
    await vi.advanceTimersByTimeAsync(TICK * 10);
    await stop(first);
    expect(store.balls).toHaveLength(10);
    const stateAtStop = structuredClone(store.state);

    const second = startRun(store, { seed: 2 });
    await vi.advanceTimersByTimeAsync(0);
    expect(second.orchestrator.state).toEqual(stateAtStop);
    await vi.advanceTimersByTimeAsync(TICK * 5);
    await stop(second);

    expect(store.calls.create).toBe(1);
    expect(store.balls).toHaveLength(15);
    expectContinuousHistory(store);
  });

  it("retries a transient snapshot failure with bounded backoff before starting", async () => {
    const store = new MemorySimulatorStore();
    let failures = 2;
    store.beforeSnapshot = () => {
      if (failures-- > 0) throw new SimulatorRepositoryError("DATABASE_ERROR", "connection reset");
    };
    const run = startRun(store);
    await vi.advanceTimersByTimeAsync(0);
    expect(store.calls.snapshot).toBe(1);
    await vi.advanceTimersByTimeAsync(999);
    expect(store.calls.snapshot).toBe(1);
    await vi.advanceTimersByTimeAsync(1); // 1 s after the first failure
    expect(store.calls.snapshot).toBe(2);
    await vi.advanceTimersByTimeAsync(2_000); // 2 s after the second
    expect(store.calls.snapshot).toBe(3);
    expect(run.orchestrator.status).toBe("running");
    await stop(run);
  });

  describe("refuses to start on inconsistent history", () => {
    it.each<[string, (store: MemorySimulatorStore) => void, RegExp]>([
      [
        "a corrupted historical total",
        (store) => {
          const { state, deliveries } = persistedMatch(30);
          deliveries[10] = { ...deliveries[10]!, runsAfter: 999 };
          store.seed(state, deliveries);
        },
        /DELIVERY_TOTALS_MISMATCH at seq 11/,
      ],
      [
        "a persisted state that differs from the replay",
        (store) => {
          const { state, deliveries } = persistedMatch(30);
          store.seed({ ...state, runs: state.runs + 1 }, deliveries);
        },
        /STATE_MISMATCH.*runs persisted=/,
      ],
      [
        "a ball beyond the persisted lastSeq",
        (store) => {
          const { deliveries } = persistedMatch(31);
          store.seed(persistedMatch(30).state, deliveries);
        },
        /STATE_MISMATCH/,
      ],
      [
        "Ball history without a MatchState",
        (store) => {
          store.matchExists = true;
          store.balls = persistedMatch(5).deliveries;
        },
        /MATCH_STATE_NOT_FOUND/,
      ],
      [
        "a Match row without MatchState or balls",
        (store) => {
          store.matchExists = true;
        },
        /refusing to create a second match/,
      ],
    ])("halts on %s and writes nothing", async (_label, setUp, reason) => {
      const store = new MemorySimulatorStore();
      setUp(store);
      const before = structuredClone({ state: store.state, balls: store.balls });
      const run = startRun(store);
      await vi.advanceTimersByTimeAsync(TICK * 10);

      expect(run.orchestrator.status).toBe("halted");
      expect(run.orchestrator.haltReason).toMatch(reason);
      expect(run.logs.some((l) => l.includes("HALTED"))).toBe(true);
      expect(store.calls.persist).toBe(0);
      expect(store.calls.status).toBe(0); // never marked LIVE
      expect(run.randomCalls()).toBe(0);
      expect({ state: store.state, balls: store.balls }).toEqual(before);

      await stop(run);
      expect(vi.getTimerCount()).toBe(0);
    });
  });
});

describe("ticks", () => {
  it("generates and persists exactly one delivery per tick, 2.5 s start-to-start", async () => {
    const store = new MemorySimulatorStore();
    const persistAt: number[] = [];
    store.beforePersist = () => {
      persistAt.push(Date.now());
    };
    const run = startRun(store);
    await vi.advanceTimersByTimeAsync(0);
    const startedAt = Date.now();

    for (let n = 1; n <= 6; n += 1) {
      await vi.advanceTimersByTimeAsync(TICK);
      expect(store.calls.persist).toBe(n);
      expect(store.balls).toHaveLength(n);
    }
    expect(persistAt.map((t) => t - startedAt)).toEqual([1, 2, 3, 4, 5, 6].map((n) => n * TICK));
    await stop(run);
  });

  it("never overlaps ticks when persisting is slower than the interval, and does not burst to catch up", async () => {
    const store = new MemorySimulatorStore();
    let active = 0;
    let maxActive = 0;
    const startedAt: number[] = [];
    store.beforePersist = async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      startedAt.push(Date.now());
      await new Promise((resolve) => setTimeout(resolve, 6_000));
      active -= 1;
    };
    const run = startRun(store);
    await vi.advanceTimersByTimeAsync(TICK + 40_000);

    expect(maxActive).toBe(1);
    const gaps = startedAt.slice(1).map((t, i) => t - startedAt[i]!);
    // The next tick starts right after a slow one (a zero-delay timer, which
    // Node clamps to 1 ms): never before it finished, never a catch-up burst.
    for (const gap of gaps) {
      expect(gap).toBeGreaterThanOrEqual(6_000);
      expect(gap).toBeLessThan(6_000 + TICK);
    }
    expect(store.balls.length).toBeGreaterThanOrEqual(6);
    await stop(run);
    expectContinuousHistory(store);
  });

  it("advances the in-memory state only after the persist succeeded", async () => {
    const store = new MemorySimulatorStore();
    const gate = deferred();
    store.beforePersist = () => gate.promise;
    const run = startRun(store);
    await vi.advanceTimersByTimeAsync(TICK);

    expect(store.calls.persist).toBe(1);
    expect(run.orchestrator.state!.lastSeq).toBe(0); // persist in flight
    gate.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(run.orchestrator.state).toEqual(store.state);
    expect(run.orchestrator.state!.lastSeq).toBe(1);
    store.beforePersist = null;
    await stop(run);
  });
});

describe("innings and loops", () => {
  it("moves from innings 1 to 2 and on to new loops with a continuous seq", async () => {
    const store = new MemorySimulatorStore();
    const run = startRun(store, { timing: { tickIntervalMs: 1 } });
    for (let guard = 0; store.state === null || store.state.loopNo < 3; guard += 1) {
      if (guard > 2_000) throw new Error("the match never reached loop 3");
      await vi.advanceTimersByTimeAsync(50);
    }
    await stop(run);

    const order = store.balls.map((b) => `${b.loopNo}.${b.innings}`).filter((key, i, all) => key !== all[i - 1]);
    expect(order.slice(0, 4)).toEqual(["1.1", "1.2", "2.1", "2.2"]);
    expectContinuousHistory(store);

    // Each second innings chases its first innings' total + 1; no break between innings.
    const lastOf = (loop: number, innings: number) => store.balls.filter((b) => b.loopNo === loop && b.innings === innings).at(-1)!;
    const firstOf = (loop: number, innings: number) => store.balls.find((b) => b.loopNo === loop && b.innings === innings)!;
    for (const loop of [1, 2]) {
      expect(firstOf(loop, 2).seq).toBe(lastOf(loop, 1).seq + 1);
      expect(firstOf(loop + 1, 1).seq).toBe(lastOf(loop, 2).seq + 1);
    }
    expect(run.logs.some((l) => /innings 1 of loop 1 ended .* next: loop 1, innings 2, .*target \d+/.test(l))).toBe(true);
    expect(run.logs.some((l) => /innings 2 of loop 1 ended .* next: loop 2, innings 1/.test(l))).toBe(true);
  });

  it("persists each innings-ending ball together with the next innings' opening state", async () => {
    const store = new MemorySimulatorStore();
    const crossings: { delivery: Delivery; nextState: InningsState; stateAfterCall: InningsState }[] = [];
    store.afterPersist = (params) => {
      if (params.delivery.loopNo !== params.nextState.loopNo || params.delivery.innings !== params.nextState.innings) {
        crossings.push({ delivery: params.delivery, nextState: params.nextState, stateAfterCall: structuredClone(store.state!) });
      }
    };
    const run = startRun(store, { seed: 9, timing: { tickIntervalMs: 1 } });
    for (let guard = 0; crossings.length < 3; guard += 1) {
      if (guard > 2_000) throw new Error("fewer than three innings completed");
      await vi.advanceTimersByTimeAsync(50);
    }
    await stop(run);

    const [toSecond, toNextLoop, toSecondAgain] = crossings as [(typeof crossings)[0], (typeof crossings)[0], (typeof crossings)[0]];
    for (const crossing of crossings) {
      // One persist call wrote the final ball and the opening state.
      expect(crossing.stateAfterCall).toEqual(crossing.nextState);
      expect(crossing.nextState).toMatchObject({ runs: 0, wickets: 0, legalBalls: 0, dismissedBatterIds: [], lastSeq: crossing.delivery.seq });
    }
    expect(toSecond.nextState).toMatchObject({ loopNo: 1, innings: 2, target: toSecond.delivery.runsAfter + 1 });
    expect(toNextLoop.nextState).toMatchObject({ loopNo: 2, innings: 1, target: null });
    expect(toSecondAgain.nextState).toMatchObject({ loopNo: 2, innings: 2, target: toSecondAgain.delivery.runsAfter + 1 });
  });
});

describe("persistence failures, stale state and retries", () => {
  it("does not advance on a failed persist: it reloads the snapshot after a delay, then retries the same seq", async () => {
    const { state, deliveries } = persistedMatch(20);
    const store = new MemorySimulatorStore().seed(state, deliveries);
    let fail = true;
    store.beforePersist = () => {
      if (fail) {
        fail = false;
        throw new SimulatorRepositoryError("DATABASE_ERROR", "connection lost");
      }
    };
    const run = startRun(store);
    await vi.advanceTimersByTimeAsync(TICK);

    expect(store.calls.persist).toBe(1);
    expect(store.balls).toHaveLength(20);
    expect(run.orchestrator.state).toEqual(state); // not advanced
    expect(store.calls.snapshot).toBe(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(store.calls.snapshot).toBe(2); // reloaded before retrying
    await vi.advanceTimersByTimeAsync(TICK);
    expect(store.balls.map((b) => b.seq).at(-1)).toBe(21);
    await stop(run);
    expectContinuousHistory(store);
  });

  it("creates no duplicate when a persist committed but reported an error", async () => {
    const store = new MemorySimulatorStore();
    let ambiguous = 2;
    store.afterPersist = () => {
      if (ambiguous-- > 0) throw new SimulatorRepositoryError("DATABASE_ERROR", "commit acknowledgement lost");
    };
    const run = startRun(store);
    await vi.advanceTimersByTimeAsync(TICK * 12);
    await stop(run);

    expect(new Set(store.balls.map((b) => b.seq)).size).toBe(store.balls.length);
    expectContinuousHistory(store);
    expect(run.logs.filter((l) => l.includes("reloading in")).length).toBe(2);
  });

  it("bounds retry delays (doubling up to the maximum) and never loops tightly", async () => {
    const store = new MemorySimulatorStore();
    let failures = 5;
    store.beforePersist = () => {
      if (failures-- > 0) throw new SimulatorRepositoryError("DATABASE_ERROR", "down");
    };
    const snapshotsAt: number[] = [];
    store.beforeSnapshot = () => {
      snapshotsAt.push(Date.now());
    };
    const run = startRun(store, { timing: { retryBaseDelayMs: 1_000, retryMaxDelayMs: 3_000 } });
    await vi.advanceTimersByTimeAsync(60_000);
    await stop(run);

    // Initial snapshot, then one reload per failure, each after its backoff delay.
    expect(snapshotsAt).toHaveLength(6);
    const persistsPerReload = store.calls.persist - store.calls.persistSucceeded;
    expect(persistsPerReload).toBe(5);
    expect(run.logs.filter((l) => l.includes("reloading in")).map((l) => /in (\d+) ms/.exec(l)![1])).toEqual([
      "1000",
      "2000",
      "3000",
      "3000",
      "3000",
    ]);
    expectContinuousHistory(store);
  });

  it("does not overwrite a concurrent writer: STALE_STATE reloads and continues from its state", async () => {
    const { state, deliveries } = persistedMatch(20);
    const store = new MemorySimulatorStore().seed(state, deliveries);
    const otherRandom = createSeededRandom(777);
    let theirs: Delivery | undefined;
    store.beforePersist = () => {
      if (theirs === undefined) theirs = otherWriterCommits(store, otherRandom); // commits seq 21 first
    };
    const run = startRun(store);
    await vi.advanceTimersByTimeAsync(TICK);

    expect(store.balls).toHaveLength(21);
    expect(store.balls[20]).toEqual(theirs); // the other writer's ball survives
    expect(run.logs.some((l) => l.includes("stale state at seq 20"))).toBe(true);
    await vi.advanceTimersByTimeAsync(TICK);
    expect(run.orchestrator.state!.lastSeq).toBe(22);
    expect(store.balls[20]).toEqual(theirs);
    await stop(run);
    expectContinuousHistory(store);
  });

  it("halts instead of retrying when a persist reveals corrupted history (DUPLICATE_SEQUENCE)", async () => {
    const store = new MemorySimulatorStore();
    store.beforePersist = (params) => {
      // A ball MatchState does not account for appears at the next seq.
      store.balls.push({ ...params.delivery });
    };
    const run = startRun(store);
    await vi.advanceTimersByTimeAsync(TICK * 4);
    expect(run.orchestrator.status).toBe("halted");
    expect(run.orchestrator.haltReason).toMatch(/STATE_MISMATCH/);
    expect(store.calls.persist).toBe(1);
    await stop(run);
  });

  it("halts on a non-retryable repository error", async () => {
    const store = new MemorySimulatorStore();
    store.beforePersist = () => {
      throw new SimulatorRepositoryError("INVALID_PERSIST_REQUEST", "bug");
    };
    const run = startRun(store);
    await vi.advanceTimersByTimeAsync(TICK * 4);
    expect(run.orchestrator.status).toBe("halted");
    expect(store.calls.persist).toBe(1);
    await stop(run);
  });
});

describe("leadership cancellation and stopping", () => {
  it("generates no delivery after the signal aborts", async () => {
    const store = new MemorySimulatorStore();
    const run = startRun(store);
    await vi.advanceTimersByTimeAsync(TICK * 2);
    expect(store.balls).toHaveLength(2);
    const randomCalls = run.randomCalls();

    run.controller.abort();
    await vi.advanceTimersByTimeAsync(TICK * 10);
    await run.done;
    expect(run.randomCalls()).toBe(randomCalls);
    expect(store.calls.persist).toBe(2);
    expect(run.orchestrator.status).toBe("stopped");
  });

  it("discards a delivery when leadership is lost while it is being generated", async () => {
    const store = new MemorySimulatorStore();
    const controller = new AbortController();
    const seeded = createSeededRandom(5);
    let abortOnNextCall = false;
    const orchestrator = createSimulatorOrchestrator({
      repository: store,
      log: () => {},
      random: () => {
        if (abortOnNextCall) controller.abort();
        return seeded();
      },
    });
    const done = orchestrator.run(controller.signal);
    await vi.advanceTimersByTimeAsync(TICK);
    expect(store.balls).toHaveLength(1);

    abortOnNextCall = true;
    await vi.advanceTimersByTimeAsync(TICK);
    await done;
    expect(store.calls.persist).toBe(1);
    expect(store.balls).toHaveLength(1);
    expect(orchestrator.state).toEqual(store.state);
  });

  it("finishes an in-flight persist after an abort, then starts nothing new", async () => {
    const store = new MemorySimulatorStore();
    const gate = deferred();
    store.beforePersist = () => gate.promise;
    const run = startRun(store);
    await vi.advanceTimersByTimeAsync(TICK);
    run.controller.abort();
    gate.resolve();
    await run.done;

    expect(store.balls).toHaveLength(1);
    expect(run.orchestrator.state).toEqual(store.state);
    await vi.advanceTimersByTimeAsync(TICK * 5);
    expect(store.calls.persist).toBe(1);
  });

  it.each([
    ["between ticks", 1_000],
    ["right after recovery", 0],
    ["during a retry backoff", TICK + 500],
  ])("leaves no scheduled work after stopping %s", async (label, elapsed) => {
    const store = new MemorySimulatorStore();
    if (label === "during a retry backoff") {
      store.beforePersist = () => {
        throw new SimulatorRepositoryError("DATABASE_ERROR", "down");
      };
    }
    const run = startRun(store);
    await vi.advanceTimersByTimeAsync(elapsed);
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    await stop(run);
    expect(vi.getTimerCount()).toBe(0);
    expect(run.orchestrator.status).toBe("stopped");
  });

  it("can run again for a new leadership term, starting from fresh recovery", async () => {
    const store = new MemorySimulatorStore();
    const orchestrator = createSimulatorOrchestrator({ repository: store, random: createSeededRandom(8), log: () => {} });
    const term1 = new AbortController();
    const done1 = orchestrator.run(term1.signal);
    await vi.advanceTimersByTimeAsync(TICK * 3);
    term1.abort();
    await done1;

    const term2 = new AbortController();
    const done2 = orchestrator.run(term2.signal);
    await vi.advanceTimersByTimeAsync(TICK * 2);
    term2.abort();
    await done2;

    expect(store.calls.snapshot).toBe(2);
    expect(store.balls).toHaveLength(5);
    expectContinuousHistory(store);
  });
});

describe("leadership cancellation during startup recovery", () => {
  type Call = { method: keyof SimulatorStore; afterAbort: boolean };

  /** Wraps the store, recording each call and whether the signal had already aborted when it was made. */
  function recording(store: MemorySimulatorStore, signal: AbortSignal): { store: SimulatorStore; calls: Call[] } {
    const calls: Call[] = [];
    const record = (method: keyof SimulatorStore) => calls.push({ method, afterAbort: signal.aborted });
    return {
      calls,
      store: {
        readRecoveryHistory: (id, visitor) => (record("readRecoveryHistory"), store.readRecoveryHistory(id, visitor)),
        createMatchWithState: (p) => (record("createMatchWithState"), store.createMatchWithState(p)),
        assignMatchTeams: (id, t) => (record("assignMatchTeams"), store.assignMatchTeams(id, t)),
        updateMatchStatus: (id, st) => (record("updateMatchStatus"), store.updateMatchStatus(id, st)),
        persistDelivery: (p) => (record("persistDelivery"), store.persistDelivery(p)),
      },
    };
  }

  /** Starts a run whose log can trigger an abort, and drives it to completion. */
  async function runUntilDone(
    store: MemorySimulatorStore,
    abortWhen: { log?: RegExp; hook?: (abort: () => void) => void },
  ) {
    const controller = new AbortController();
    const logs: string[] = [];
    abortWhen.hook?.(() => controller.abort());
    const recorded = recording(store, controller.signal);
    const orchestrator = createSimulatorOrchestrator({
      repository: recorded.store,
      random: createSeededRandom(1),
      log: (line) => {
        logs.push(line);
        if (abortWhen.log?.test(line)) controller.abort();
      },
    });
    const done = orchestrator.run(controller.signal);
    await vi.advanceTimersByTimeAsync(TICK * 4);
    await done; // resolves on its own: the signal aborted during recovery
    return { orchestrator, logs, calls: recorded.calls };
  }

  function expectCancelledCleanly(result: Awaited<ReturnType<typeof runUntilDone>>, store: MemorySimulatorStore) {
    expect(result.orchestrator.status).toBe("stopped");
    expect(result.orchestrator.haltReason).toBeNull(); // cancellation is not a failure
    expect(result.logs.some((l) => l.includes("HALTED"))).toBe(false);
    expect(result.logs.some((l) => l.includes("recovery attempt"))).toBe(false); // no retry
    expect(result.logs.some((l) => l.includes("leadership lost during recovery"))).toBe(true);
    expect(result.calls.filter((c) => c.afterAbort)).toEqual([]); // nothing started after the abort
    expect(store.calls.persist).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  }

  it("stops when leadership is lost while the recovery snapshot is loading (empty database: no creation)", async () => {
    const store = new MemorySimulatorStore();
    const result = await runUntilDone(store, { hook: (abort) => (store.beforeSnapshot = abort) });

    expect(result.calls.map((c) => c.method)).toEqual(["readRecoveryHistory"]);
    expect(store.calls.create).toBe(0);
    expect(store.matchExists).toBe(false);
    expect(result.logs.some((l) => l.includes("after loading the snapshot"))).toBe(true);
    expectCancelledCleanly(result, store);
  });

  it("stops when leadership is lost while the snapshot of an existing match is loading (not marked LIVE)", async () => {
    const { state, deliveries } = persistedMatch(20);
    const store = new MemorySimulatorStore().seed(state, deliveries);
    const result = await runUntilDone(store, { hook: (abort) => (store.beforeSnapshot = abort) });

    expect(result.calls.map((c) => c.method)).toEqual(["readRecoveryHistory"]);
    expect(store.calls.status).toBe(0);
    expect(store.status).toBe("UPCOMING");
    expectCancelledCleanly(result, store);
  });

  it("does not create the demo match when leadership is lost just before creation", async () => {
    const store = new MemorySimulatorStore();
    const result = await runUntilDone(store, { log: /has no state and no balls: creating it/ });

    expect(result.calls.map((c) => c.method)).toEqual(["readRecoveryHistory"]);
    expect(store.calls.create).toBe(0);
    expect(store.matchExists).toBe(false);
    expect(result.logs.some((l) => l.includes("before creating the match"))).toBe(true);
    expectCancelledCleanly(result, store);
  });

  it("makes no further write when leadership is lost while creation is in flight", async () => {
    const store = new MemorySimulatorStore();
    const result = await runUntilDone(store, { hook: (abort) => (store.beforeCreate = abort) });

    // The creation already started completes; nothing follows it.
    expect(result.calls.map((c) => c.method)).toEqual(["readRecoveryHistory", "createMatchWithState"]);
    expect(store.matchExists).toBe(true);
    expect(store.calls.status).toBe(0);
    expect(store.status).toBe("UPCOMING");
    expect(result.logs.some((l) => l.includes("after creating the match"))).toBe(true);
    expectCancelledCleanly(result, store);
  });

  it("treats a creation that fails after leadership was lost as cancellation, not a failure", async () => {
    const store = new MemorySimulatorStore();
    const result = await runUntilDone(store, {
      hook: (abort) =>
        (store.beforeCreate = () => {
          abort();
          throw new SimulatorRepositoryError("DATABASE_ERROR", "connection dropped");
        }),
    });
    expect(result.calls.map((c) => c.method)).toEqual(["readRecoveryHistory", "createMatchWithState"]);
    expect(result.logs.some((l) => /after an in-flight operation failed/.test(l))).toBe(true);
    expectCancelledCleanly(result, store);
  });

  it("does not mark an existing match LIVE when leadership is lost after verification", async () => {
    const { state, deliveries } = persistedMatch(20);
    const store = new MemorySimulatorStore().seed(state, deliveries);
    const result = await runUntilDone(store, { log: /recovered "demo" from 20 balls/ });

    expect(result.calls.map((c) => c.method)).toEqual(["readRecoveryHistory"]);
    expect(store.calls.status).toBe(0);
    expect(store.status).toBe("UPCOMING");
    expect(result.logs.some((l) => l.includes("before marking the match LIVE"))).toBe(true);
    expectCancelledCleanly(result, store);
  });

  it("does not mark a newly created match LIVE when leadership is lost after creation", async () => {
    const store = new MemorySimulatorStore();
    const result = await runUntilDone(store, { log: /created match "demo"/ });

    expect(result.calls.map((c) => c.method)).toEqual(["readRecoveryHistory", "createMatchWithState"]);
    expect(store.calls.status).toBe(0);
    expectCancelledCleanly(result, store);
  });

  it("does not reload after a duplicate creation once leadership is lost", async () => {
    const store = new MemorySimulatorStore();
    const result = await runUntilDone(store, {
      hook: (abort) =>
        (store.beforeCreate = () => {
          store.matchExists = true; // someone else created it meanwhile
          abort();
        }),
    });
    expect(result.calls.map((c) => c.method)).toEqual(["readRecoveryHistory", "createMatchWithState"]);
    expect(store.calls.snapshot).toBe(1);
    expect(result.logs.some((l) => l.includes("after a duplicate creation attempt"))).toBe(true);
    expectCancelledCleanly(result, store);
  });

  it("still recovers normally, then marks LIVE, when leadership is kept", async () => {
    const store = new MemorySimulatorStore();
    const controller = new AbortController();
    const recorded = recording(store, controller.signal);
    const orchestrator = createSimulatorOrchestrator({ repository: recorded.store, random: createSeededRandom(1), log: () => {} });
    const done = orchestrator.run(controller.signal);
    await vi.advanceTimersByTimeAsync(0);
    // Teams are assigned (a no-op for a match just created with them) before it is marked LIVE.
    expect(recorded.calls.map((c) => c.method)).toEqual(["readRecoveryHistory", "createMatchWithState", "assignMatchTeams", "updateMatchStatus"]);
    expect(store.status).toBe("LIVE");
    controller.abort();
    await done;
    expect(recorded.calls.filter((c) => c.afterAbort)).toEqual([]);
  });
});

describe("retry jitter and pool exhaustion (M3)", () => {
  it("jitters retry delays within the doubling caps", async () => {
    const store = new MemorySimulatorStore();
    let failures = 5;
    store.beforePersist = () => {
      if (failures-- > 0) throw new SimulatorRepositoryError("DATABASE_ERROR", "down");
    };
    const run = startRun(store, { timing: { retryBaseDelayMs: 1_000, retryMaxDelayMs: 3_000 }, retryRandom: () => 0.5 });
    await vi.advanceTimersByTimeAsync(60_000);
    await stop(run);
    expect(run.logs.filter((l) => l.includes("reloading in")).map((l) => /in (\d+) ms/.exec(l)![1])).toEqual([
      "500",
      "1000",
      "1500",
      "1500",
      "1500",
    ]);
    expectContinuousHistory(store);
  });

  it("treats an exhausted pool like a transient failure: backs off, reloads and continues", async () => {
    const store = new MemorySimulatorStore();
    let failures = 2;
    store.beforePersist = () => {
      if (failures-- > 0) throw new SimulatorRepositoryError("POOL_EXHAUSTED", "no free connection");
    };
    const run = startRun(store);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(run.orchestrator.status).toBe("running");
    expect(run.logs.filter((l) => l.includes("POOL_EXHAUSTED") && l.includes("reloading in"))).toHaveLength(2);
    await stop(run);
    expectContinuousHistory(store);
  });
});

describe("paginated startup recovery (M3b A2)", () => {
  /** A run on `store` whose signal the test controls. */
  function controlledRun(store: MemorySimulatorStore) {
    const controller = new AbortController();
    const logs: string[] = [];
    const orchestrator = createSimulatorOrchestrator({ repository: store, random: createSeededRandom(3), log: (line) => logs.push(line) });
    const done = orchestrator.run(controller.signal);
    return { orchestrator, controller, done, logs };
  }

  it("verifies a long history in pages of at most 1000 balls and resumes from it", async () => {
    const { state, deliveries } = persistedMatch(2_500);
    const store = new MemorySimulatorStore().seed(state, deliveries);
    const run = startRun(store);
    await vi.advanceTimersByTimeAsync(TICK);
    expect(store.recoveryPages).toEqual([1_000, 1_000, 500]);
    expect(run.orchestrator.status).toBe("running");
    expect(run.logs.some((l) => l.includes('recovered "demo" from 2500 balls'))).toBe(true);
    expect(store.balls.at(-1)!.seq).toBe(2_501);
    await stop(run);
    expectContinuousHistory(store);
  });

  it("halts on corruption in a later page without writing, and reads no page after it", async () => {
    const { state, deliveries } = persistedMatch(50);
    const store = new MemorySimulatorStore().seed(state, deliveries);
    store.recoveryPageSize = 10;
    store.balls[36] = { ...store.balls[36]!, runsAfter: store.balls[36]!.runsAfter + 7 }; // ball 37, page 4
    const run = startRun(store);
    await vi.advanceTimersByTimeAsync(TICK * 4);
    expect(run.orchestrator.status).toBe("halted");
    expect(run.orchestrator.haltReason).toMatch(/DELIVERY_TOTALS_MISMATCH at seq 37/);
    expect(store.recoveryPages).toEqual([10, 10, 10, 10]); // page 5 never handed over
    expect(store.calls.persist).toBe(0);
    expect(store.calls.status).toBe(0); // not marked LIVE
    await stop(run);
  });

  it("halts with STATE_MISMATCH for an extra row beyond lastSeq in the last page", async () => {
    const { state, deliveries } = persistedMatch(31);
    const store = new MemorySimulatorStore().seed(persistedMatch(30).state, deliveries); // 31 balls, state at 30
    store.recoveryPageSize = 10;
    expect(state.lastSeq).toBe(31);
    const run = startRun(store);
    await vi.advanceTimersByTimeAsync(TICK * 4);
    expect(run.orchestrator.status).toBe("halted");
    expect(run.orchestrator.haltReason).toMatch(/STATE_MISMATCH/);
    expect(store.recoveryPages).toEqual([10, 10, 10, 1]);
    expect(store.calls.persist).toBe(0);
    await stop(run);
  });

  it("halts with SEQUENCE_GAP for a missing ball across a page boundary", async () => {
    const { state, deliveries } = persistedMatch(40);
    const store = new MemorySimulatorStore().seed(state, deliveries.filter((d) => d.seq !== 21)); // first ball of page 3
    store.recoveryPageSize = 10;
    const run = startRun(store);
    await vi.advanceTimersByTimeAsync(TICK * 4);
    expect(run.orchestrator.haltReason).toMatch(/SEQUENCE_GAP at seq 21/);
    expect(store.calls.persist).toBe(0);
    await stop(run);
  });

  it("stops reading pages once leadership is lost, writes nothing and cancels cleanly", async () => {
    const { state, deliveries } = persistedMatch(50);
    const store = new MemorySimulatorStore().seed(state, deliveries);
    store.recoveryPageSize = 10;
    const run = controlledRun(store);
    store.afterRecoveryPage = (index) => {
      if (index === 1) run.controller.abort(); // lost while page 2 was being verified
    };
    await vi.advanceTimersByTimeAsync(TICK * 4);
    await run.done;
    expect(store.recoveryPages).toEqual([10, 10, 10]); // the next page was refused at once
    expect(run.orchestrator.status).toBe("stopped");
    expect(run.orchestrator.haltReason).toBeNull();
    expect(run.logs.some((l) => l.includes("leadership lost during recovery after loading the snapshot"))).toBe(true);
    expect(run.logs.some((l) => l.includes("HALTED") || l.includes("recovered"))).toBe(false);
    expect(store.calls.persist).toBe(0);
    expect(store.calls.status).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("re-verifies the full history in pages after a failed persist, as before", async () => {
    const { state, deliveries } = persistedMatch(25);
    const store = new MemorySimulatorStore().seed(state, deliveries);
    store.recoveryPageSize = 10;
    let fail = true;
    store.beforePersist = () => {
      if (fail) {
        fail = false;
        throw new SimulatorRepositoryError("DATABASE_ERROR", "connection lost");
      }
    };
    const run = startRun(store);
    await vi.advanceTimersByTimeAsync(TICK + 1_000);
    expect(store.recoveryPages).toEqual([10, 10, 5, 10, 10, 5]); // startup, then the whole history again
    await vi.advanceTimersByTimeAsync(TICK);
    expect(store.balls.at(-1)!.seq).toBe(26);
    await stop(run);
    expectContinuousHistory(store);
  });
});

describe("manual deliveries (POST /api/matches/:id/simulate)", () => {
  /** Settles a promise into a value, so a rejection is never unhandled under fake timers. */
  const outcome = <T>(promise: Promise<T>) =>
    promise.then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, code: error instanceof SimulatorCommandError ? error.code : String(error) }),
    );

  it("refuses with NOT_LEADER while the simulator is not running (before run, during recovery, after stop)", async () => {
    const store = new MemorySimulatorStore();
    const gate = deferred();
    store.beforeSnapshot = () => gate.promise;
    const orchestrator = createSimulatorOrchestrator({ repository: store, random: createSeededRandom(1), log: () => {} });
    expect(await outcome(orchestrator.requestDelivery({ matchId: DEMO_MATCH_ID }))).toEqual({ ok: false, code: "NOT_LEADER" });

    const controller = new AbortController();
    const done = orchestrator.run(controller.signal);
    await vi.advanceTimersByTimeAsync(0);
    expect(orchestrator.status).toBe("recovering");
    expect(await outcome(orchestrator.requestDelivery({ matchId: DEMO_MATCH_ID }))).toEqual({ ok: false, code: "NOT_LEADER" });

    gate.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(orchestrator.status).toBe("running");
    controller.abort();
    await done;
    expect(await outcome(orchestrator.requestDelivery({ matchId: DEMO_MATCH_ID }))).toEqual({ ok: false, code: "NOT_LEADER" });
    expect(store.calls.persist).toBe(0);
  });

  it("refuses a match this simulator does not run with NOT_SIMULATED", async () => {
    const store = new MemorySimulatorStore();
    const run = startRun(store);
    await vi.advanceTimersByTimeAsync(0);
    expect(await outcome(run.orchestrator.requestDelivery({ matchId: "other" }))).toEqual({ ok: false, code: "NOT_SIMULATED" });
    expect(store.calls.persist).toBe(0);
    await stop(run);
  });

  it("bowls the next ball immediately through the normal tick and resolves with the persisted delivery", async () => {
    const { state, deliveries } = persistedMatch(12);
    const store = new MemorySimulatorStore().seed(state, deliveries);
    const run = startRun(store);
    await vi.advanceTimersByTimeAsync(0);

    const result = await outcome(run.orchestrator.requestDelivery({ matchId: DEMO_MATCH_ID }));
    // No timer had to fire: the request woke the loop.
    expect(result.ok).toBe(true);
    const delivery = (result as { value: Delivery }).value;
    expect(delivery.seq).toBe(13);
    expect(store.balls.at(-1)).toEqual(delivery);
    expect(run.orchestrator.state).toEqual(store.state);
    expectContinuousHistory(store);
    await stop(run);
  });

  it("keeps the scheduled cadence: the scheduled tick still runs at its time after a manual delivery", async () => {
    const store = new MemorySimulatorStore();
    const run = startRun(store);
    await vi.advanceTimersByTimeAsync(1_000);
    await run.orchestrator.requestDelivery({ matchId: DEMO_MATCH_ID });
    expect(store.balls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(TICK - 1_000);
    expect(store.balls).toHaveLength(2); // the scheduled tick, at 2.5 s
    await vi.advanceTimersByTimeAsync(TICK);
    expect(store.balls).toHaveLength(3);
    await stop(run);
    expectContinuousHistory(store);
  });

  it("never overlaps a scheduled delivery: a request during an in-flight persist runs after it", async () => {
    const store = new MemorySimulatorStore();
    let active = 0;
    let maxActive = 0;
    const gate = deferred();
    store.beforePersist = async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      if (store.calls.persist === 1) await gate.promise; // the scheduled tick is stuck mid-persist
      active -= 1;
    };
    const run = startRun(store);
    await vi.advanceTimersByTimeAsync(TICK);
    expect(store.calls.persist).toBe(1);

    const manual = outcome(run.orchestrator.requestDelivery({ matchId: DEMO_MATCH_ID }));
    await vi.advanceTimersByTimeAsync(0);
    expect(store.calls.persist).toBe(1); // queued behind the scheduled tick, not started

    gate.resolve();
    const result = await manual;
    expect(result).toMatchObject({ ok: true, value: { seq: 2 } });
    expect(maxActive).toBe(1);
    await stop(run);
    expectContinuousHistory(store);
  });

  it("serves concurrent requests one at a time, in order, each with its own consecutive seq", async () => {
    const store = new MemorySimulatorStore();
    let active = 0;
    let maxActive = 0;
    store.beforePersist = async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await Promise.resolve();
      active -= 1;
    };
    const run = startRun(store);
    await vi.advanceTimersByTimeAsync(0);

    const results = await Promise.all(
      Array.from({ length: 5 }, () => outcome(run.orchestrator.requestDelivery({ matchId: DEMO_MATCH_ID }))),
    );
    expect(results.map((r) => (r.ok ? r.value.seq : r.code))).toEqual([1, 2, 3, 4, 5]);
    expect(maxActive).toBe(1);
    await stop(run);
    expectContinuousHistory(store);
  });

  it("refuses with BUSY beyond the queue limit, without running the refused request", async () => {
    const store = new MemorySimulatorStore();
    const gate = deferred();
    store.beforePersist = () => gate.promise;
    const run = startRun(store);
    await vi.advanceTimersByTimeAsync(0);

    const first = outcome(run.orchestrator.requestDelivery({ matchId: DEMO_MATCH_ID, queueTimeoutMs: 60_000 })); // taken by the loop, stuck
    await vi.advanceTimersByTimeAsync(0);
    const queued = Array.from({ length: MAX_PENDING_MANUAL_DELIVERIES }, () =>
      outcome(run.orchestrator.requestDelivery({ matchId: DEMO_MATCH_ID, queueTimeoutMs: 60_000 })),
    );
    expect(await outcome(run.orchestrator.requestDelivery({ matchId: DEMO_MATCH_ID }))).toEqual({ ok: false, code: "BUSY" });

    store.beforePersist = null;
    gate.resolve();
    const all = await Promise.all([first, ...queued]);
    expect(all.every((r) => r.ok)).toBe(true);
    expect(store.balls).toHaveLength(1 + MAX_PENDING_MANUAL_DELIVERIES);
    await stop(run);
    expectContinuousHistory(store);
  });

  it("drops a request the loop could not start in time with TIMEOUT, and never runs it later", async () => {
    const store = new MemorySimulatorStore();
    const gate = deferred();
    store.beforePersist = () => gate.promise;
    const run = startRun(store);
    await vi.advanceTimersByTimeAsync(TICK); // the scheduled tick is now stuck mid-persist

    const late = outcome(run.orchestrator.requestDelivery({ matchId: DEMO_MATCH_ID, queueTimeoutMs: 1_000 }));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await late).toEqual({ ok: false, code: "TIMEOUT" });

    store.beforePersist = null;
    gate.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(store.balls).toHaveLength(1); // only the scheduled ball: the timed-out request never ran
    await stop(run);
  });

  it("rejects queued requests with NOT_LEADER when leadership is lost, persisting nothing for them", async () => {
    const store = new MemorySimulatorStore();
    const gate = deferred();
    store.beforePersist = () => gate.promise;
    const run = startRun(store);
    await vi.advanceTimersByTimeAsync(TICK);

    const queued = outcome(run.orchestrator.requestDelivery({ matchId: DEMO_MATCH_ID, queueTimeoutMs: 60_000 }));
    run.controller.abort();
    gate.resolve();
    await run.done;
    expect(await queued).toEqual({ ok: false, code: "NOT_LEADER" });
    expect(store.calls.persist).toBe(1); // the in-flight scheduled tick only
  });

  it("reports DELIVERY_FAILED when persisting fails, advances nothing, and keeps simulating", async () => {
    const { state, deliveries } = persistedMatch(5);
    const store = new MemorySimulatorStore().seed(state, deliveries);
    let fail = true;
    store.beforePersist = () => {
      if (fail) {
        fail = false;
        throw new SimulatorRepositoryError("DATABASE_ERROR", "connection lost");
      }
    };
    const run = startRun(store);
    await vi.advanceTimersByTimeAsync(0);

    const result = outcome(run.orchestrator.requestDelivery({ matchId: DEMO_MATCH_ID }));
    await vi.advanceTimersByTimeAsync(0);
    expect(await result).toEqual({ ok: false, code: "DELIVERY_FAILED" });
    expect(store.balls).toHaveLength(5);
    expect(run.orchestrator.state).toEqual(state);

    await vi.advanceTimersByTimeAsync(1_000 + TICK); // reload after the backoff, then the next tick
    expect(store.balls.at(-1)!.seq).toBe(6);
    await stop(run);
    expectContinuousHistory(store);
  });
});

describe("demo match teams", () => {
  it("creates a new demo match with team1 and team2", async () => {
    const store = new MemorySimulatorStore();
    const run = startRun(store);
    await vi.advanceTimersByTimeAsync(0);
    expect(store.calls.create).toBe(1);
    expect(store.teams).toEqual({ team1Id: "team1", team2Id: "team2" });
    expect(run.orchestrator.status).toBe("running");
    await stop(run);
  });

  it("gives an existing demo match without teams its teams before marking it LIVE, leaving history and score untouched", async () => {
    const { state, deliveries } = persistedMatch(40);
    const store = new MemorySimulatorStore().seed(state, deliveries);
    let statusAtAssignment: string | null = null;
    store.beforeAssignTeams = () => {
      statusAtAssignment = store.status;
    };
    const run = startRun(store);
    await vi.advanceTimersByTimeAsync(0);

    expect(store.teams).toEqual({ team1Id: "team1", team2Id: "team2" });
    expect(statusAtAssignment).toBe("UPCOMING"); // assigned before LIVE
    expect(store.status).toBe("LIVE");
    expect(store.state).toEqual(state); // MatchState untouched
    expect(store.balls).toEqual(deliveries); // history untouched
    expect(run.orchestrator.state).toEqual(state);
    await stop(run);
  });

  it("never overwrites an existing assignment, and repeating recovery is a no-op", async () => {
    const { state, deliveries } = persistedMatch(10);
    const store = new MemorySimulatorStore().seed(state, deliveries);
    store.teams = { team1Id: "team2", team2Id: "team1" }; // deliberately assigned otherwise
    for (let term = 0; term < 2; term += 1) {
      const run = startRun(store);
      await vi.advanceTimersByTimeAsync(0);
      await stop(run);
    }
    expect(store.teams).toEqual({ team1Id: "team2", team2Id: "team1" });
    expect(store.calls.assignTeams).toBe(2);
  });

  it("keeps simulating when the teams cannot be assigned (missing Team rows): teams are display data", async () => {
    const { state, deliveries } = persistedMatch(10);
    const store = new MemorySimulatorStore().seed(state, deliveries);
    store.knownTeams = new Set();
    const run = startRun(store);
    await vi.advanceTimersByTimeAsync(TICK);
    expect(run.orchestrator.status).toBe("running");
    expect(store.teams).toEqual({ team1Id: null, team2Id: null });
    expect(store.balls).toHaveLength(11); // the next ball was still bowled
    expect(run.logs.some((line) => line.includes("could not assign teams") && line.includes("db:seed:teams"))).toBe(true);
    await stop(run);
  });

  it("halts instead of creating a demo match whose Team rows are missing", async () => {
    const store = new MemorySimulatorStore();
    store.knownTeams = new Set();
    const run = startRun(store);
    await vi.advanceTimersByTimeAsync(0);
    expect(run.orchestrator.status).toBe("halted");
    expect(run.orchestrator.haltReason).toMatch(/TEAMS_NOT_FOUND/);
    expect(store.matchExists).toBe(false);
    await stop(run);
  });

  it("assigns no teams once leadership is lost during recovery", async () => {
    const { state, deliveries } = persistedMatch(10);
    const store = new MemorySimulatorStore().seed(state, deliveries);
    const gate = deferred();
    store.beforeSnapshot = () => gate.promise;
    const run = startRun(store);
    await vi.advanceTimersByTimeAsync(0);
    run.controller.abort();
    gate.resolve();
    await run.done;
    expect(store.calls.assignTeams).toBe(0);
    expect(store.teams).toEqual({ team1Id: null, team2Id: null });
  });

  it("gives a match other than the demo match no teams unless configured", async () => {
    const store = new MemorySimulatorStore();
    const orchestrator = createSimulatorOrchestrator({ repository: store, random: createSeededRandom(1), matchId: "other", log: () => {} });
    const controller = new AbortController();
    const done = orchestrator.run(controller.signal);
    await vi.advanceTimersByTimeAsync(0);
    expect(store.teams).toEqual({ team1Id: null, team2Id: null });
    expect(store.calls.assignTeams).toBe(0);
    controller.abort();
    await vi.runOnlyPendingTimersAsync();
    await done;
  });
});
