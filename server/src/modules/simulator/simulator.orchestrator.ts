/**
 * Simulator orchestration: runs the demo match while this process holds
 * simulator leadership. `run(signal)` is the leadership manager's onLeader
 * callback; it returns once `signal` aborts.
 *
 * Flow per leadership term:
 *   1. Recover: stream the state and the full history from one consistent
 *      read-only snapshot in pages, verifying it page by page (the checks of
 *      recoverMatchState; only the running state is kept, and leadership is
 *      checked after every page), or create the demo match if it has no
 *      state and no balls; then mark the match LIVE. Inconsistent or
 *      unreadable history halts the simulator without writing anything.
 *      The read is one transaction with a 120 s timeout whose duration grows
 *      with the history: paging bounds memory, not the transaction.
 *   2. Tick every 2.5 s start-to-start (never overlapping): generate a
 *      delivery, apply it with the scoring engine, move to the next innings
 *      if it ended, persist delivery + next state atomically (compare-and-
 *      update on lastSeq), and only then advance the in-memory state.
 *   3. On a failed persist nothing advances: after a bounded delay (none for
 *      a stale state) the state is reloaded and re-verified from the database
 *      before the next tick.
 *
 * All scoring, transition, validation and persistence rules live in the
 * existing modules; this file only sequences them.
 */
import { fullJitter, type RetryRandom } from "../../lib/jitter.js";
import { applyDelivery } from "../scoring/scoring.engine.js";
import { ScoringError } from "../scoring/scoring.errors.js";
import type { InningsState } from "../scoring/scoring.types.js";
import { createDemoRoster, DEMO_INNINGS_CONFIG, DEMO_MATCH_ID, DEMO_MATCH_NAME } from "./simulator.config.js";
import { DeliveryGeneratorError, SimulatorRepositoryError, SimulatorStateError } from "./simulator.errors.js";
import { generateDelivery } from "./simulator.generator.js";
import { nextInningsState } from "./simulator.innings.js";
import { createHistoryVerifier, type HistoryVerifier } from "./simulator.recovery.js";
import type { SimulatorRepository } from "./simulator.repository.js";
import type { RandomFn } from "./simulator.types.js";

/** The repository calls the orchestrator needs. */
export type SimulatorStore = Pick<
  SimulatorRepository,
  "readRecoveryHistory" | "createMatchWithState" | "persistDelivery" | "updateMatchStatus"
>;

export interface OrchestratorTiming {
  /** Delivery cadence, start-to-start. */
  tickIntervalMs: number;
  /** First retry delay after a transient failure; doubles per consecutive failure. */
  retryBaseDelayMs: number;
  /** Upper bound for the retry delay. */
  retryMaxDelayMs: number;
}

export const DEFAULT_ORCHESTRATOR_TIMING: Readonly<OrchestratorTiming> = Object.freeze({
  tickIntervalMs: 2_500,
  retryBaseDelayMs: 1_000,
  retryMaxDelayMs: 30_000,
});

export type OrchestratorStatus = "idle" | "recovering" | "running" | "halted" | "stopped";

export interface OrchestratorOptions {
  repository: SimulatorStore;
  random: RandomFn;
  matchId?: string;
  matchName?: string;
  timing?: Partial<OrchestratorTiming>;
  log?: (message: string) => void;
  /** Clock for scheduling; defaults to Date.now (fake-timer friendly). */
  now?: () => number;
  /** Full jitter for retry delays (e.g. Math.random); without it delays are exactly the backoff cap. Never the delivery `random`. */
  retryRandom?: RetryRandom;
}

export interface SimulatorOrchestrator {
  /** onLeader callback: simulates until `signal` aborts. Never throws. */
  run(signal: AbortSignal): Promise<void>;
  readonly status: OrchestratorStatus;
  /** The last successfully persisted state, or null before recovery. */
  readonly state: InningsState | null;
  /** Why the simulator halted, while status is "halted". */
  readonly haltReason: string | null;
}

/** Unrecoverable: stop simulating and leave the data untouched. */
class SimulatorHalt extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "SimulatorHalt";
  }
}

function describe(error: unknown): string {
  if (error instanceof SimulatorRepositoryError || error instanceof SimulatorStateError) {
    return `${error.name} ${error.code}: ${error.message}`;
  }
  if (error instanceof ScoringError || error instanceof DeliveryGeneratorError) {
    return `${error.name} ${error.code}: ${error.message}`;
  }
  if (error instanceof Error) return error.name;
  return "unknown error";
}

/**
 * Errors that retrying cannot fix: malformed or inconsistent records, a
 * bug in delivery generation, or Ball history without a MatchState.
 */
function isFatal(error: unknown): boolean {
  if (error instanceof SimulatorStateError || error instanceof ScoringError || error instanceof DeliveryGeneratorError) {
    return true;
  }
  return (
    error instanceof SimulatorRepositoryError &&
    (error.code === "MATCH_STATE_NOT_FOUND" || error.code === "INVALID_PERSIST_REQUEST" || error.code === "MATCH_NOT_FOUND")
  );
}

/** Resolves after `ms`, or immediately when `signal` aborts; leaves no timer behind. */
function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, Math.max(0, ms));
    signal.addEventListener("abort", done, { once: true });
  });
}

function untilAborted(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    signal.addEventListener("abort", () => resolve(), { once: true });
  });
}

function position(state: InningsState): string {
  return `loop ${state.loopNo}, innings ${state.innings}, seq ${state.lastSeq}`;
}

export function createSimulatorOrchestrator(options: OrchestratorOptions): SimulatorOrchestrator {
  const repository = options.repository;
  const matchId = options.matchId ?? DEMO_MATCH_ID;
  const matchName = options.matchName ?? DEMO_MATCH_NAME;
  const timing: OrchestratorTiming = { ...DEFAULT_ORCHESTRATOR_TIMING, ...options.timing };
  const now = options.now ?? Date.now;
  const log = (message: string) => (options.log ?? console.log)(`[simulator] ${message}`);
  const config = DEMO_INNINGS_CONFIG;

  let status: OrchestratorStatus = "idle";
  let state: InningsState | null = null;
  let haltReason: string | null = null;

  const backoff = (failures: number) =>
    fullJitter(Math.min(timing.retryMaxDelayMs, timing.retryBaseDelayMs * 2 ** Math.max(0, failures - 1)), options.retryRandom);

  /**
   * The verified state to simulate from, or null if `signal` aborted first.
   * Transient failures are retried with bounded backoff; anything that
   * indicates broken or missing history throws SimulatorHalt.
   */
  async function recover(signal: AbortSignal): Promise<InningsState | null> {
    let failures = 0;
    while (!signal.aborted) {
      try {
        const recovered = await loadVerifiedState(signal);
        if (recovered === "cancelled") return null;
        if (recovered === "retry") continue;
        // Leadership may have been lost while verifying: no write without it.
        if (signal.aborted) {
          cancelled("before marking the match LIVE");
          return null;
        }
        // Only a verified match is marked LIVE (it stays LIVE across leadership changes).
        await repository.updateMatchStatus(matchId, "LIVE");
        return recovered;
      } catch (error) {
        // An operation that was in flight when leadership was lost may fail
        // afterwards: that is cancellation, not a recovery failure.
        if (signal.aborted) {
          cancelled(`after an in-flight operation failed (${describe(error)})`);
          return null;
        }
        if (error instanceof SimulatorHalt) throw error;
        if (isFatal(error)) throw new SimulatorHalt(`recovery of "${matchId}" failed: ${describe(error)}`, { cause: error });
        failures += 1;
        const delay = backoff(failures);
        log(`recovery attempt ${failures} failed (${describe(error)}); retrying in ${delay} ms`);
        await sleep(delay, signal);
      }
    }
    return null;
  }

  /** Logs that recovery stopped because leadership was lost; never a failure. */
  function cancelled(when: string): "cancelled" {
    log(`leadership lost during recovery ${when}: stopping without further database operations`);
    return "cancelled";
  }

  /**
   * One recovery attempt: the verified (or newly created) state, "retry",
   * "cancelled" when leadership was lost (checked after every database
   * operation and before every write), or a throw.
   */
  async function loadVerifiedState(signal: AbortSignal): Promise<InningsState | "retry" | "cancelled"> {
    let verifier: HistoryVerifier | null = null;
    const read = await repository.readRecoveryHistory(matchId, {
      start: (persisted) => {
        verifier = createHistoryVerifier(persisted);
      },
      // Leadership is checked after every page: once lost, stop reading
      // (the read-only transaction then simply ends) and cancel below.
      page: (deliveries) => !signal.aborted && verifier!.addPage(deliveries),
    });
    if (signal.aborted) return cancelled("after loading the snapshot");
    if (read === null) {
      log(`match "${matchId}" has no state and no balls: creating it`);
      if (signal.aborted) return cancelled("before creating the match");
      try {
        const opening = await repository.createMatchWithState({ matchId, name: matchName });
        log(`created match "${matchId}" at ${position(opening)}`);
        if (signal.aborted) return cancelled("after creating the match");
        return opening;
      } catch (error) {
        if (!(error instanceof SimulatorRepositoryError && error.code === "MATCH_ALREADY_EXISTS")) throw error;
        if (signal.aborted) return cancelled("after a duplicate creation attempt");
        // Created meanwhile, or a Match row without state: look again, never create twice.
        // Only whether a state exists matters here: stop at the first page.
        const again = await repository.readRecoveryHistory(matchId, { start: () => {}, page: () => false });
        if (signal.aborted) return cancelled("after reloading the snapshot");
        if (again === null) {
          throw new SimulatorHalt(`match "${matchId}" exists without a MatchState; refusing to create a second match`, {
            cause: error,
          });
        }
        return "retry";
      }
    }
    const checked = verifier as HistoryVerifier | null;
    if (checked === null) throw new SimulatorHalt(`recovery of "${matchId}" read no MatchState`);
    const result = checked.finish();
    if (result.status === "failed") {
      const { code, seq, message, differences } = result.failure;
      const detail = differences?.length
        ? `; differences: ${differences.map((d) => `${d.field} persisted=${JSON.stringify(d.persisted)} expected=${JSON.stringify(d.expected)}`).join(", ")}`
        : "";
      throw new SimulatorHalt(`recovery of "${matchId}" failed: ${code}${seq === null ? "" : ` at seq ${seq}`}: ${message}${detail}`, {
        cause: result.failure,
      });
    }
    log(`recovered "${matchId}" from ${checked.ballsReplayed} balls at ${position(result.state)}`);
    return result.state;
  }

  /**
   * One delivery: generate, score, transition, persist. Returns the state to
   * continue from; the input state is returned unchanged if `signal` aborted
   * before anything was persisted. Throws if persisting failed.
   */
  async function tick(current: InningsState, signal: AbortSignal): Promise<InningsState> {
    if (signal.aborted) return current;
    const input = generateDelivery(current, { config, roster: createDemoRoster(current.innings), random: options.random });
    const { state: applied, delivery } = applyDelivery(current, input, config);
    const next = applied.isCompleted ? nextInningsState(applied, config) : applied;
    // Leadership lost while computing: discard the delivery, persist nothing.
    if (signal.aborted) return current;

    await repository.persistDelivery({ matchId, expectedLastSeq: current.lastSeq, delivery, nextState: next });

    if (applied.isCompleted) {
      log(
        `innings ${applied.innings} of loop ${applied.loopNo} ended at ${applied.runs}/${applied.wickets} ` +
          `(${applied.legalBalls} legal balls, seq ${applied.lastSeq}); next: ${position(next)}` +
          (next.target === null ? "" : `, target ${next.target}`),
      );
    }
    return next;
  }

  async function simulate(signal: AbortSignal, initial: InningsState): Promise<void> {
    state = initial;
    let nextTickAt = now() + timing.tickIntervalMs;
    let failures = 0;

    while (!signal.aborted) {
      await sleep(nextTickAt - now(), signal);
      if (signal.aborted) break;
      const tickStartedAt = now();
      nextTickAt = tickStartedAt + timing.tickIntervalMs;

      try {
        state = await tick(state, signal);
        failures = 0;
        continue;
      } catch (error) {
        if (isFatal(error)) throw new SimulatorHalt(`tick at ${position(state)} failed: ${describe(error)}`, { cause: error });
        if (error instanceof SimulatorRepositoryError && error.code === "STALE_STATE") {
          log(`stale state at seq ${state.lastSeq} (database is at ${error.actualLastSeq ?? "?"}); reloading without writing`);
        } else {
          failures += 1;
          const delay = backoff(failures);
          log(`persisting the delivery after seq ${state.lastSeq} failed (${describe(error)}); reloading in ${delay} ms`);
          await sleep(delay, signal);
        }
      }

      // Nothing was advanced: reload and re-verify from the database.
      const recovered = await recover(signal);
      if (recovered === null) break;
      state = recovered;
      nextTickAt = Math.max(nextTickAt, now());
    }
  }

  async function run(signal: AbortSignal): Promise<void> {
    status = "recovering";
    haltReason = null;
    state = null;
    log(`leadership acquired: starting "${matchId}"`);
    try {
      const recovered = await recover(signal);
      if (recovered !== null) {
        status = "running";
        await simulate(signal, recovered);
      }
    } catch (error) {
      const reason = error instanceof SimulatorHalt ? error.message : `unexpected error: ${describe(error)}`;
      status = "halted";
      haltReason = reason;
      log(
        `HALTED: ${reason}. Match history is left untouched; no simulator work runs in this process ` +
          "until it regains leadership after a restart or leadership change.",
      );
      // Keep leadership without working, so no instance simulates on broken data.
      await untilAborted(signal);
    } finally {
      status = "stopped";
      log(`stopped "${matchId}"${state === null ? "" : ` at ${position(state)}`}`);
    }
  }

  return {
    run,
    get status() {
      return status;
    },
    get state() {
      return state;
    },
    get haltReason() {
      return haltReason;
    },
  };
}
