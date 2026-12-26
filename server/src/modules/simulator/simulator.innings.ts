/**
 * Pure innings transitions for the continuous demo match: each loop is two
 * innings (team 1 bats first, see createDemoRoster), and the next loop starts
 * straight after the second innings. `seq` never resets.
 *
 * State rules come from the scoring engine (`validateInningsState`,
 * `validateCompletedInnings`); only the simulator's own rules (loop and
 * innings numbering, targets, roster, database integer limits) live here.
 */
import { validateCompletedInnings, validateInningsState } from "../scoring/scoring.engine.js";
import type { Delivery, InningsConfig, InningsState } from "../scoring/scoring.types.js";
import { createDemoRoster } from "./simulator.config.js";
import { SimulatorStateError, type SimulatorStateErrorCode } from "./simulator.errors.js";

/** Largest value of a PostgreSQL INTEGER column (seq, loopNo, runs, ...). */
export const INT4_MAX = 2_147_483_647;

export interface OpeningInningsParams {
  matchId: string;
  loopNo: number;
  innings: number;
  /** seq of the last ball before this innings (0 for the match's first). */
  lastSeq: number;
  /** null for the first innings; first innings total + 1 for the second. */
  target: number | null;
}

function isIntegerInRange(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;
}

/**
 * The simulator's own numbering rules for any innings state: loop >= 1,
 * innings 1 or 2, a target exactly in the second innings, and a next seq
 * that still fits the database. Returns a message, or null when they hold.
 */
export function simulatorRuleViolation(state: Pick<InningsState, "loopNo" | "innings" | "target" | "lastSeq">): string | null {
  if (!isIntegerInRange(state.loopNo, 1, INT4_MAX)) return `loopNo must be an integer from 1, got ${state.loopNo}`;
  if (state.innings !== 1 && state.innings !== 2) return `innings must be 1 or 2, got ${state.innings}`;
  if (state.innings === 1 && state.target !== null) return "the first innings cannot have a target";
  if (state.innings === 2 && !isIntegerInRange(state.target, 1, INT4_MAX)) {
    return "the second innings needs a positive target";
  }
  if (!isIntegerInRange(state.lastSeq, 0, INT4_MAX - 1)) return `lastSeq must leave room for the next seq, got ${state.lastSeq}`;
  return null;
}

/**
 * Players in the state that are not in the demo roster of its innings:
 * batters (at the crease or dismissed) from the batting order, bowlers from
 * the bowlers. Returns a message, or null when all belong.
 */
export function rosterViolation(state: InningsState): string | null {
  const roster = createDemoRoster(state.innings);
  const batters = [state.strikerId, state.nonStrikerId, ...state.dismissedBatterIds];
  const foreignBatter = batters.find((id) => !roster.battingOrder.includes(id));
  if (foreignBatter !== undefined) return `batter ${foreignBatter} is not in innings ${state.innings}'s batting order`;
  const bowlers = [state.currentBowlerId, state.previousBowlerId].filter((id): id is string => id !== null);
  const foreignBowler = bowlers.find((id) => !roster.bowlers.includes(id));
  if (foreignBowler !== undefined) return `bowler ${foreignBowler} is not one of innings ${state.innings}'s bowlers`;
  return null;
}

/**
 * The state before the first ball of an innings: the roster's first two
 * batters at the crease (slot 1 on strike), no bowler yet (the generator
 * picks the first over's bowler), nothing scored, nobody dismissed, and
 * `lastSeq` carried over unchanged.
 */
export function openingInningsState(params: OpeningInningsParams): InningsState {
  const { matchId, loopNo, innings, lastSeq, target } = params;
  if (typeof matchId !== "string" || matchId.length === 0) {
    throw new SimulatorStateError("INVALID_OPENING_STATE", "matchId is required");
  }
  const violation = simulatorRuleViolation({ loopNo, innings, target, lastSeq });
  if (violation !== null) throw new SimulatorStateError("INVALID_OPENING_STATE", violation);

  const roster = createDemoRoster(innings);
  return {
    matchId,
    loopNo,
    innings,
    runs: 0,
    wickets: 0,
    legalBalls: 0,
    strikerId: roster.battingOrder[0]!,
    nonStrikerId: roster.battingOrder[1]!,
    currentBowlerId: null,
    previousBowlerId: null,
    lastSeq,
    dismissedBatterIds: [],
    isCompleted: false,
    target,
  };
}

/** Target for the second innings: first innings total + 1. */
export function secondInningsTarget(firstInningsFinal: InningsState | Delivery): number {
  return ("runsAfter" in firstInningsFinal ? firstInningsFinal.runsAfter : firstInningsFinal.runs) + 1;
}

function transitionError(message: string, cause?: unknown): SimulatorStateError {
  const code: SimulatorStateErrorCode = "INVALID_TRANSITION";
  return new SimulatorStateError(code, `Cannot start the next innings: ${message}`, cause === undefined ? undefined : { cause });
}

/**
 * The opening state of the innings after `completed`: the second innings of
 * the same loop (target = runs + 1), or the first innings of the next loop.
 * Throws `SimulatorStateError` (`INVALID_TRANSITION`) unless `completed` is
 * a finished innings the scoring engine accepts and that follows the
 * simulator's rules.
 */
export function nextInningsState(completed: InningsState, config: InningsConfig): InningsState {
  if (completed.isCompleted !== true) throw transitionError("the innings is not completed");
  try {
    validateCompletedInnings(completed, config);
  } catch (error) {
    throw transitionError("the scoring engine rejects the completed innings", error);
  }
  const ruleViolation = simulatorRuleViolation(completed) ?? rosterViolation(completed);
  if (ruleViolation !== null) throw transitionError(ruleViolation);
  // Every legal ball and every wicket is a delivery with its own seq.
  if (completed.lastSeq < Math.max(1, completed.wickets, completed.legalBalls)) {
    throw transitionError("lastSeq is lower than the deliveries the innings needed");
  }

  let next: InningsState;
  try {
    next =
      completed.innings === 1
        ? openingInningsState({
            matchId: completed.matchId,
            loopNo: completed.loopNo,
            innings: 2,
            lastSeq: completed.lastSeq,
            target: secondInningsTarget(completed),
          })
        : openingInningsState({
            matchId: completed.matchId,
            loopNo: completed.loopNo + 1,
            innings: 1,
            lastSeq: completed.lastSeq,
            target: null,
          });
    validateInningsState(next, config);
  } catch (error) {
    throw transitionError("the next innings would be invalid", error);
  }
  return next;
}
