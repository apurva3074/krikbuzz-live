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
 *      The demo match is created with its teams (team1/team2); an existing
 *      match without teams gets them before it is marked LIVE (a conditional
 *      update that never overwrites, and never touches MatchState or Ball).
 *      The read is one transaction with a 120 s timeout whose duration grows
 *      with the history: paging bounds memory, not the transaction.
 *   2. Tick every 2.5 s start-to-start (never overlapping): generate a
 *      delivery, apply it with the scoring engine, move to the next innings
 *      if it ended, persist delivery + next state atomically (compare-and-
 *      update on lastSeq), and only then advance the in-memory state.
 *      A manual delivery (requestDelivery, POST /api/matches/:id/simulate)
 *      is queued for this same loop and runs as its next tick, before the
 *      scheduled one: tick() has exactly one caller, so a manual and a
 *      scheduled delivery can never run concurrently. Only an instance whose
 *      loop is running (the leader, after recovery) accepts one.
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
import type { Delivery, InningsState } from "../scoring/scoring.types.js";
import { createDemoRoster, DEMO_INNINGS_CONFIG, DEMO_MATCH_ID, DEMO_MATCH_NAME, DEMO_MATCH_VENUE, DEMO_TEAM_IDS } from "./simulator.config.js";
import { DeliveryGeneratorError, SimulatorRepositoryError, SimulatorStateError } from "./simulator.errors.js";
import { generateDelivery } from "./simulator.generator.js";
import { nextInningsState } from "./simulator.innings.js";
import { createHistoryVerifier, type HistoryVerifier } from "./simulator.recovery.js";
import type { MatchTeams, SimulatorRepository } from "./simulator.repository.js";
import type { RandomFn } from "./simulator.types.js";

/** The repository calls the orchestrator needs. */
export type SimulatorStore = Pick<
  SimulatorRepository,
  "readRecoveryHistory" | "createMatchWithState" | "persistDelivery" | "updateMatchStatus" | "assignMatchTeams"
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
  /** Venue given to a newly created match (never changes an existing one). Default: DEMO_MATCH_VENUE. */
  matchVenue?: string;
  /**
   * The match's teams: given to a newly created match, and assigned to an
   * existing one that has none (never overwriting an assignment). Defaults
   * to DEMO_TEAM_IDS for the demo match and to none for any other; null = none.
   */
  teams?: MatchTeams | null;
  timing?: Partial<OrchestratorTiming>;
  log?: (message: string) => void;
  /** Clock for scheduling; defaults to Date.now (fake-timer friendly). */
  now?: () => number;
  /** Full jitter for retry delays (e.g. Math.random); without it delays are exactly the backoff cap. Never the delivery `random`. */
  retryRandom?: RetryRandom;
  /**
   * Called with each delivery after its transaction committed (so its score
   * update has already been notified), e.g. to queue AI commentary. Must
   * return at once: it is called synchronously and never awaited, and a
   * throw is logged and ignored, so it can never delay or fail a tick.
   */
  onDeliveryPersisted?: (delivery: Delivery) => void;
}

/** Most manual deliveries queued at once; more are refused with BUSY. */
export const MAX_PENDING_MANUAL_DELIVERIES = 8;
/** How long a manual delivery may wait for the loop before it is dropped (never run) with TIMEOUT. */
export const DEFAULT_MANUAL_QUEUE_TIMEOUT_MS = 10_000;

export type SimulatorCommandCode = "NOT_LEADER" | "NOT_SIMULATED" | "BUSY" | "TIMEOUT" | "DELIVERY_FAILED";

/** Why a manual delivery (requestDelivery) was not delivered. The message never holds row data. */
export class SimulatorCommandError extends Error {
  constructor(
    readonly code: SimulatorCommandCode,
    message: string,
  ) {
    super(message);
    this.name = "SimulatorCommandError";
  }
}

type ManualResult = { ok: true; delivery: Delivery } | { ok: false; error: SimulatorCommandError };

interface ManualRequest {
  /** Settles the caller's promise; only the first call has an effect. */
  settle(result: ManualResult): void;
}

/** The manual-delivery command, as the HTTP layer needs it. */
export type SimulatorCommands = Pick<SimulatorOrchestrator, "requestDelivery" | "matchId">;

export interface SimulatorOrchestrator {
  /** onLeader callback: simulates until `signal` aborts. Never throws. */
  run(signal: AbortSignal): Promise<void>;
  /**
   * One delivery now, persisted by the running loop exactly like a scheduled
   * tick and never concurrently with one. Rejects with SimulatorCommandError.
   */
  requestDelivery(params: { matchId: string; queueTimeoutMs?: number }): Promise<Delivery>;
  /** The match this simulator runs. */
  readonly matchId: string;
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
    (error.code === "MATCH_STATE_NOT_FOUND" ||
      error.code === "INVALID_PERSIST_REQUEST" ||
      error.code === "MATCH_NOT_FOUND" ||
      // Creating the match needs its Team rows: retrying cannot create them.
      error.code === "TEAMS_NOT_FOUND")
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
  const matchVenue = options.matchVenue ?? DEMO_MATCH_VENUE;
  const teams: MatchTeams | null =
    options.teams !== undefined ? options.teams : matchId === DEMO_MATCH_ID ? { ...DEMO_TEAM_IDS } : null;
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
        await assignTeams(signal);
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

  /**
   * Gives a verified match that has no teams its configured ones (a match
   * created before teams existed). Conditional, so an existing assignment is
   * never overwritten and repeating it is a no-op. It writes only Match's
   * team ids: never MatchState or Ball. Teams are display data, so a failure
   * (e.g. the Team rows are missing) is logged and simulation continues.
   */
  async function assignTeams(signal: AbortSignal): Promise<void> {
    if (teams === null || signal.aborted) return;
    try {
      const outcome = await repository.assignMatchTeams(matchId, teams);
      if (outcome === "assigned") log(`assigned teams ${teams.team1Id} and ${teams.team2Id} to "${matchId}"`);
    } catch (error) {
      if (signal.aborted) return;
      log(`could not assign teams to "${matchId}" (${describe(error)}); continuing without them (run npm run db:seed:teams)`);
    }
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
        const opening = await repository.createMatchWithState({ matchId, name: matchName, venue: matchVenue, ...(teams === null ? {} : { teams }) });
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

  /** Hands a committed delivery to onDeliveryPersisted; never throws, never waits. */
  function afterPersist(delivery: Delivery): void {
    if (options.onDeliveryPersisted === undefined) return;
    try {
      options.onDeliveryPersisted(delivery);
    } catch (error) {
      log(`onDeliveryPersisted failed for seq ${delivery.seq} (${describe(error)}); ignored`);
    }
  }

  /**
   * One delivery: generate, score, transition, persist. Returns the state to
   * continue from and the persisted delivery; the input state and no
   * delivery if `signal` aborted before anything was persisted. Throws if
   * persisting failed.
   */
  async function tick(current: InningsState, signal: AbortSignal): Promise<{ state: InningsState; delivery: Delivery | null }> {
    if (signal.aborted) return { state: current, delivery: null };
    const input = generateDelivery(current, { config, roster: createDemoRoster(current.innings), random: options.random });
    const { state: applied, delivery } = applyDelivery(current, input, config);
    const next = applied.isCompleted ? nextInningsState(applied, config) : applied;
    // Leadership lost while computing: discard the delivery, persist nothing.
    if (signal.aborted) return { state: current, delivery: null };

    await repository.persistDelivery({ matchId, expectedLastSeq: current.lastSeq, delivery, nextState: next });
    afterPersist(delivery);

    if (applied.isCompleted) {
      log(
        `innings ${applied.innings} of loop ${applied.loopNo} ended at ${applied.runs}/${applied.wickets} ` +
          `(${applied.legalBalls} legal balls, seq ${applied.lastSeq}); next: ${position(next)}` +
          (next.target === null ? "" : `, target ${next.target}`),
      );
    }
    return { state: next, delivery };
  }

  /**
   * Manual deliveries (requestDelivery) waiting for the loop, FIFO. Only the
   * simulate loop takes from it, so a manual delivery is just one more tick
   * of the same loop: it never overlaps a scheduled one.
   */
  const pending: ManualRequest[] = [];
  /** Wakes the loop from its wait for the next scheduled tick; set only while it waits. */
  let wakeLoop: (() => void) | null = null;
  /** True only while the simulate loop is accepting manual deliveries. */
  let acceptingManual = false;

  function rejectPending(code: SimulatorCommandCode, message: string): void {
    for (const request of pending.splice(0)) request.settle({ ok: false, error: new SimulatorCommandError(code, message) });
  }

  /** Resolves after `ms`, when `signal` aborts, or as soon as a manual delivery is requested. */
  function waitForTickOrCommand(ms: number, signal: AbortSignal): Promise<void> {
    if (pending.length > 0 || signal.aborted) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", done);
        wakeLoop = null;
        resolve();
      };
      const timer = setTimeout(done, Math.max(0, ms));
      signal.addEventListener("abort", done, { once: true });
      wakeLoop = done;
    });
  }

  async function simulate(signal: AbortSignal, initial: InningsState): Promise<void> {
    state = initial;
    let nextTickAt = now() + timing.tickIntervalMs;
    let failures = 0;
    acceptingManual = true;

    try {
      while (!signal.aborted) {
        await waitForTickOrCommand(nextTickAt - now(), signal);
        if (signal.aborted) break;
        // A manual delivery runs first; otherwise only a due scheduled tick runs.
        const manual = pending.shift() ?? null;
        if (manual === null) {
          if (now() < nextTickAt) continue;
          nextTickAt = now() + timing.tickIntervalMs;
        }

        try {
          const result = await tick(state, signal);
          state = result.state;
          failures = 0;
          if (manual !== null) {
            manual.settle(
              result.delivery === null
                ? { ok: false, error: new SimulatorCommandError("NOT_LEADER", "Leadership was lost before the delivery was persisted") }
                : { ok: true, delivery: result.delivery },
            );
          }
          continue;
        } catch (error) {
          manual?.settle({
            ok: false,
            error: new SimulatorCommandError("DELIVERY_FAILED", `The delivery could not be persisted: ${describe(error)}`),
          });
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
    } finally {
      // Leadership lost, halted or stopped: nothing queued may wait for a loop that is gone.
      acceptingManual = false;
      wakeLoop = null;
      rejectPending("NOT_LEADER", "The simulator is not running on this instance");
    }
  }

  /**
   * Asks the running loop for one delivery now, through the normal tick
   * (generation, scoring, compare-and-update persistence, notification).
   * Rejects with SimulatorCommandError: NOT_LEADER when this instance is not
   * running the simulator, BUSY when MAX_PENDING_MANUAL_DELIVERIES are
   * already queued, TIMEOUT when the loop did not start it within
   * `queueTimeoutMs` (it is then never run), DELIVERY_FAILED when persisting
   * failed (nothing was written; the loop recovers as for a scheduled tick).
   */
  function requestDelivery(params: { matchId: string; queueTimeoutMs?: number }): Promise<Delivery> {
    if (params.matchId !== matchId) {
      return Promise.reject(new SimulatorCommandError("NOT_SIMULATED", `Match ${params.matchId} is not simulated by this simulator`));
    }
    if (!acceptingManual || status !== "running") {
      return Promise.reject(new SimulatorCommandError("NOT_LEADER", "The simulator is not running on this instance"));
    }
    if (pending.length >= MAX_PENDING_MANUAL_DELIVERIES) {
      return Promise.reject(new SimulatorCommandError("BUSY", "Too many manual deliveries are waiting"));
    }
    const queueTimeoutMs = params.queueTimeoutMs ?? DEFAULT_MANUAL_QUEUE_TIMEOUT_MS;
    return new Promise<Delivery>((resolve, reject) => {
      let settled = false;
      const request: ManualRequest = {
        settle(result) {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (result.ok) resolve(result.delivery);
          else reject(result.error);
        },
      };
      // Only a request still in the queue can time out: once the loop took it, it runs to completion.
      const timer = setTimeout(() => {
        const index = pending.indexOf(request);
        if (index === -1) return;
        pending.splice(index, 1);
        request.settle({ ok: false, error: new SimulatorCommandError("TIMEOUT", "The simulator did not start the delivery in time") });
      }, queueTimeoutMs);
      pending.push(request);
      wakeLoop?.();
    });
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
    requestDelivery,
    matchId,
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
