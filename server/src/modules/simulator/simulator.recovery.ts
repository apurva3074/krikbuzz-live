/**
 * Pure recovery helpers: rebuild innings state from persisted deliveries
 * with the scoring engine and compare it with the persisted MatchState.
 *
 * - `recoverMatchState` is for start-up. It replays the match's complete
 *   retained history from seq 1 with DEMO_INNINGS_CONFIG and returns either
 *   `consistent` (persisted state and config match the replay exactly) or
 *   `failed`. It never offers a replacement state: on failure the simulator
 *   must stop, and nothing is repaired.
 * - `createHistoryVerifier` is the same check fed page by page (the
 *   recovery read streams the history in pages): it keeps only the running
 *   state, never the history, and gives exactly the result recoverMatchState
 *   gives for the concatenated pages. recoverMatchState is a one-page use.
 * - `replayHistory` is the lower-level helper: it replays any contiguous run
 *   of deliveries from a given starting seq and state, across innings and
 *   loops, and never assumes seq 1 exists.
 *
 * Neither function logs, writes storage or touches a database.
 */
import { applyDelivery, validateInningsState } from "../scoring/scoring.engine.js";
import type { Delivery, InningsConfig, InningsState } from "../scoring/scoring.types.js";
import { createDemoRoster, DEMO_INNINGS_CONFIG } from "./simulator.config.js";
import { nextInningsState, openingInningsState, rosterViolation, simulatorRuleViolation } from "./simulator.innings.js";
import { toDeliveryInput } from "./simulator.mappers.js";

export type ReplayFailureCode =
  /** The start state or seq cannot begin a replay. */
  | "INVALID_START"
  /** A ball is missing or duplicated: seq is not the next one expected. */
  | "SEQUENCE_GAP"
  | "MATCH_ID_MISMATCH"
  /** A ball names a bowler or incoming batter outside the demo roster. */
  | "ROSTER_MISMATCH"
  /** The scoring engine rejected a stored ball (wrong over, loop, innings, batters, ...). */
  | "REPLAY_REJECTED"
  /** A stored ball's runsAfter / wicketsAfter / legalBallsAfter is wrong. */
  | "DELIVERY_TOTALS_MISMATCH"
  /** A completed innings could not move to the next one. */
  | "INVALID_TRANSITION";

export interface ReplayFailure {
  code: ReplayFailureCode;
  /** seq of the offending ball, when there is one. */
  seq: number | null;
  message: string;
  cause?: unknown;
}

export interface HistoryReplayInput {
  /** seq of the first delivery; must equal `startState.lastSeq + 1`. */
  startSeq: number;
  /** Open innings state just before `startSeq`. */
  startState: InningsState;
  /** Contiguous deliveries from `startSeq`, ascending (may be empty). */
  deliveries: readonly Delivery[];
  config: InningsConfig;
}

export type HistoryReplayResult =
  | {
      ok: true;
      /** The open state after the last delivery (completed innings moved on). */
      state: InningsState;
      /** Deliveries as the engine produced them. */
      deliveries: Delivery[];
      /** The final engine state of every innings completed during the replay, in order. */
      completedInnings: InningsState[];
    }
  | {
      ok: false;
      failure: ReplayFailure;
      /** The last state that was rebuilt successfully. */
      state: InningsState;
      deliveries: Delivery[];
      completedInnings: InningsState[];
    };

function failure(code: ReplayFailureCode, seq: number | null, message: string, cause?: unknown): ReplayFailure {
  return cause === undefined ? { code, seq, message } : { code, seq, message, cause };
}

function deliveryRosterViolation(state: InningsState, d: Delivery): string | null {
  const roster = createDemoRoster(state.innings);
  if (!roster.bowlers.includes(d.bowlerId)) return `bowler ${d.bowlerId} is not one of innings ${state.innings}'s bowlers`;
  if (d.nextBatterId !== null && !roster.battingOrder.includes(d.nextBatterId)) {
    return `incoming batter ${d.nextBatterId} is not in innings ${state.innings}'s batting order`;
  }
  return null;
}

/**
 * Replays `deliveries` through the scoring engine from `startState`, moving
 * to the next innings (and loop) with `nextInningsState` whenever one
 * completes, so every second-innings target is derived from the replayed
 * first-innings total. Stops at the first missing or invalid ball and
 * reports it with the last good state.
 */
export function replayHistory(input: HistoryReplayInput): HistoryReplayResult {
  return replay(input, true);
}

/**
 * replayHistory's loop. `validateStart` is false only for a page that
 * continues a replay (its start state is the previous page's result, which
 * the single-pass replay never re-validates), so paged and single-pass
 * replays run exactly the same checks on every ball.
 */
function replay(input: HistoryReplayInput, validateStart: boolean): HistoryReplayResult {
  const { startSeq, startState, deliveries, config } = input;
  const replayed: Delivery[] = [];
  const completedInnings: InningsState[] = [];
  let state = startState;
  const fail = (f: ReplayFailure): HistoryReplayResult => ({
    ok: false,
    failure: f,
    state,
    deliveries: replayed,
    completedInnings,
  });

  if (validateStart) {
    if (startState.isCompleted) return fail(failure("INVALID_START", null, "the start state must be an open innings"));
    try {
      validateInningsState(startState, config);
    } catch (error) {
      return fail(failure("INVALID_START", null, "the scoring engine rejects the start state", error));
    }
    const startViolation = simulatorRuleViolation(startState) ?? rosterViolation(startState);
    if (startViolation !== null) return fail(failure("INVALID_START", null, startViolation));
  }
  if (startSeq !== startState.lastSeq + 1) {
    return fail(failure("INVALID_START", null, `startSeq ${startSeq} does not follow the start state's lastSeq ${startState.lastSeq}`));
  }

  for (const [index, stored] of deliveries.entries()) {
    const expectedSeq = startSeq + index;
    if (stored.seq !== expectedSeq) {
      return fail(failure("SEQUENCE_GAP", expectedSeq, `ball ${expectedSeq} is missing (found seq ${stored.seq} instead)`));
    }
    if (stored.matchId !== state.matchId) {
      return fail(failure("MATCH_ID_MISMATCH", stored.seq, `ball belongs to match ${stored.matchId}, not ${state.matchId}`));
    }
    const rosterIssue = deliveryRosterViolation(state, stored);
    if (rosterIssue !== null) return fail(failure("ROSTER_MISMATCH", stored.seq, rosterIssue));

    let result;
    try {
      result = applyDelivery(state, toDeliveryInput(stored), config);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return fail(failure("REPLAY_REJECTED", stored.seq, `the scoring engine rejects ball ${stored.seq}: ${reason}`, error));
    }
    for (const field of ["runsAfter", "wicketsAfter", "legalBallsAfter"] as const) {
      if (result.delivery[field] !== stored[field]) {
        return fail(
          failure(
            "DELIVERY_TOTALS_MISMATCH",
            stored.seq,
            `ball ${stored.seq} stores ${field} = ${stored[field]}, replay gives ${result.delivery[field]}`,
          ),
        );
      }
    }
    replayed.push(result.delivery);
    state = result.state;

    if (state.isCompleted) {
      const completed = state;
      try {
        state = nextInningsState(completed, config);
      } catch (error) {
        return fail(failure("INVALID_TRANSITION", stored.seq, `innings ending at ball ${stored.seq} cannot move on`, error));
      }
      completedInnings.push(completed);
    }
  }
  return { ok: true, state, deliveries: replayed, completedInnings };
}

// ---------------------------------------------------------------------------
// Comparison
// ---------------------------------------------------------------------------

export interface StateDifference {
  /** An InningsState field, or `config.maxLegalBalls` / `config.maxWickets`. */
  field: string;
  persisted: unknown;
  /** The replayed state's value, or the fixed demo config's. */
  expected: unknown;
}

const STATE_FIELDS = [
  "matchId",
  "loopNo",
  "innings",
  "runs",
  "wickets",
  "legalBalls",
  "strikerId",
  "nonStrikerId",
  "currentBowlerId",
  "previousBowlerId",
  "lastSeq",
  "dismissedBatterIds",
  "isCompleted",
  "target",
] as const satisfies readonly (keyof InningsState)[];

function sameValue(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => v === b[i]);
  return a === b;
}

/** Every field where the two states differ (dismissed batters in order). */
export function compareInningsState(persisted: InningsState, replayed: InningsState): StateDifference[] {
  return STATE_FIELDS.filter((field) => !sameValue(persisted[field], replayed[field])).map((field) => ({
    field,
    persisted: persisted[field],
    expected: replayed[field],
  }));
}

/** Every config field where the persisted config differs from the expected one. */
export function compareInningsConfig(persisted: InningsConfig, expected: InningsConfig): StateDifference[] {
  return (["maxLegalBalls", "maxWickets"] as const)
    .filter((field) => persisted[field] !== expected[field])
    .map((field) => ({ field: `config.${field}`, persisted: persisted[field], expected: expected[field] }));
}

// ---------------------------------------------------------------------------
// Start-up recovery
// ---------------------------------------------------------------------------

export interface StartupRecoveryInput {
  /** The persisted MatchState, as read by `fromMatchStateRecord`. */
  persisted: { state: InningsState; config: InningsConfig };
  /** Every retained ball of the match, ascending by seq, starting at seq 1. */
  deliveries: readonly Delivery[];
}

export type RecoveryFailureCode =
  | ReplayFailureCode
  /** The persisted config is not DEMO_INNINGS_CONFIG; nothing was replayed. */
  | "CONFIG_MISMATCH"
  /** The history replays cleanly but the persisted MatchState differs. */
  | "STATE_MISMATCH";

export interface RecoveryFailure {
  code: RecoveryFailureCode;
  seq: number | null;
  message: string;
  cause?: unknown;
  /** For CONFIG_MISMATCH and STATE_MISMATCH: every differing field. */
  differences?: StateDifference[];
}

export type StartupRecoveryResult =
  /** Persisted MatchState and config match the full replay exactly. */
  | { status: "consistent"; state: InningsState; config: InningsConfig }
  /** The simulator must not start. No replacement state is offered. */
  | { status: "failed"; failure: RecoveryFailure };

function failed(f: RecoveryFailure): StartupRecoveryResult {
  return { status: "failed", failure: f };
}

/**
 * Start-up recovery: checks the persisted config against DEMO_INNINGS_CONFIG,
 * replays the whole history from seq 1 (loop 1, innings 1) and requires the
 * replayed state to equal the persisted MatchState in every field.
 */
export function recoverMatchState(input: StartupRecoveryInput): StartupRecoveryResult {
  const verifier = createHistoryVerifier(input.persisted);
  verifier.addPage(input.deliveries);
  return verifier.finish();
}

/** The start-up recovery check, fed the history one page at a time. */
export interface HistoryVerifier {
  /**
   * Replays the next page: balls in ascending seq, continuing the previous
   * pages. Returns false once the verification has failed (later pages
   * cannot change the result, so the caller may stop reading).
   */
  addPage(deliveries: readonly Delivery[]): boolean;
  /** Balls replayed so far. */
  readonly ballsReplayed: number;
  /** The result for every page added; call after the last page. */
  finish(): StartupRecoveryResult;
}

/**
 * The checks of recoverMatchState, in the same order and with the same
 * failures, over a history delivered in pages: the config first (before any
 * ball), then ball 1 must start the history, then every ball is replayed from
 * the opening state across innings and loops, and finally the persisted
 * MatchState must equal the replayed state in every field. Only the running
 * state is kept between pages.
 */
export function createHistoryVerifier(persisted: StartupRecoveryInput["persisted"]): HistoryVerifier {
  const config = DEMO_INNINGS_CONFIG;
  let failure: RecoveryFailure | null = null;
  let state: InningsState | null = null; // the open state after the balls replayed so far
  let replayedCount = 0;

  const configDifferences = compareInningsConfig(persisted.config, config);
  if (configDifferences.length > 0) {
    failure = {
      code: "CONFIG_MISMATCH",
      seq: null,
      message: `persisted config ${configDifferences.map((d) => d.field).join(", ")} differs from DEMO_INNINGS_CONFIG`,
      differences: configDifferences,
    };
  }

  /** The opening state, built once (after the ball-1 check, as recoverMatchState orders them). */
  const opening = (): InningsState | null => {
    try {
      return openingInningsState({ matchId: persisted.state.matchId, loopNo: 1, innings: 1, lastSeq: 0, target: null });
    } catch (error) {
      failure = { code: "INVALID_START", seq: null, message: "the match's opening state cannot be built", cause: error };
      return null;
    }
  };

  return {
    get ballsReplayed() {
      return replayedCount;
    },

    addPage(deliveries) {
      if (failure !== null) return false;
      if (deliveries.length === 0) return true;
      if (state === null) {
        const first = deliveries[0]!;
        if (first.seq !== 1) {
          failure = { code: "SEQUENCE_GAP", seq: 1, message: `ball 1 is missing (history starts at seq ${first.seq})` };
          return false;
        }
        state = opening();
        if (state === null) return false;
      }
      const continuing = replayedCount > 0; // the first page starts from the opening state, validated like replayHistory does
      const result = replay({ startSeq: state.lastSeq + 1, startState: state, deliveries, config }, !continuing);
      replayedCount += result.deliveries.length;
      state = result.state;
      if (!result.ok) {
        failure = result.failure;
        return false;
      }
      return true;
    },

    finish() {
      if (failure === null && state === null) state = opening(); // no balls at all
      if (failure !== null) return failed(failure);
      const differences = compareInningsState(persisted.state, state!);
      if (differences.length > 0) {
        return failed({
          code: "STATE_MISMATCH",
          seq: null,
          message: `persisted MatchState differs from the replayed history in ${differences.map((d) => d.field).join(", ")}`,
          differences,
        });
      }
      return { status: "consistent", state: state!, config };
    },
  };
}
