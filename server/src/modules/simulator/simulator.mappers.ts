/**
 * Pure mappers between Prisma records and the scoring engine's types.
 *
 * Only Prisma *types* are imported (erased at compile time): this module never
 * loads the Prisma runtime or touches a database. Every conversion is explicit;
 * values the engine cannot represent are rejected, never cast.
 */
import type { Ball, MatchState } from "../../generated/prisma/client.js";
import type { DismissalType, ExtraType } from "../../generated/prisma/enums.js";
import { BALLS_PER_OVER, isLegalDelivery, teamRunsAdded, validateInningsState } from "../scoring/scoring.engine.js";
import type { Delivery, DeliveryInput, InningsConfig, InningsState, WicketType } from "../scoring/scoring.types.js";
import { SimulatorStateError } from "./simulator.errors.js";
import { INT4_MAX, rosterViolation, simulatorRuleViolation } from "./simulator.innings.js";

/** MatchState data to create a row (`updatedAt` is set by Prisma). */
export type MatchStateCreateData = Omit<MatchState, "updatedAt">;
/** MatchState data to update a row (its key is never rewritten). */
export type MatchStateUpdateData = Omit<MatchState, "matchId" | "updatedAt">;
/** Ball data to insert (`id` and `createdAt` come from their defaults). */
export type BallCreateData = Omit<Ball, "id" | "createdAt">;

// ---------------------------------------------------------------------------
// Enums
// ---------------------------------------------------------------------------

const WICKET_TO_DISMISSAL = {
  bowled: "BOWLED",
  caught: "CAUGHT",
  lbw: "LBW",
  runOut: "RUN_OUT",
  stumped: "STUMPED",
  hitWicket: "HIT_WICKET",
} as const satisfies Record<WicketType, DismissalType>;

/** The reverse map; RETIRED_HURT and OTHER are deliberately absent. */
const DISMISSAL_TO_WICKET: ReadonlyMap<DismissalType, WicketType> = new Map(
  (Object.entries(WICKET_TO_DISMISSAL) as [WicketType, DismissalType][]).map(([w, d]) => [d, w]),
);

export function wicketTypeToDismissal(wicketType: WicketType): DismissalType {
  const dismissal = (WICKET_TO_DISMISSAL as Record<string, DismissalType | undefined>)[wicketType];
  if (dismissal === undefined) {
    throw new SimulatorStateError("UNSUPPORTED_DISMISSAL", `Unknown wicket type: ${String(wicketType)}`);
  }
  return dismissal;
}

/** Throws for dismissal types the scoring engine does not support. */
export function dismissalToWicketType(dismissal: DismissalType): WicketType {
  const wicketType = DISMISSAL_TO_WICKET.get(dismissal);
  if (wicketType === undefined) {
    throw new SimulatorStateError(
      "UNSUPPORTED_DISMISSAL",
      `Dismissal type ${String(dismissal)} is not supported by the scoring engine`,
    );
  }
  return wicketType;
}

/**
 * The single summary extra type: wide, then no-ball, then bye, then leg-bye.
 * The separate extras columns keep the full detail (e.g. no-ball + byes).
 */
export function deriveExtraType(d: DeliveryInput): ExtraType | null {
  if (d.widePenalty === 1) return "WIDE";
  if (d.noBallPenalty === 1) return "NO_BALL";
  if (d.byeRuns > 0) return "BYE";
  if (d.legByeRuns > 0) return "LEG_BYE";
  return null;
}

// ---------------------------------------------------------------------------
// MatchState
// ---------------------------------------------------------------------------

/**
 * Reads a MatchState row as engine state and config, field by field. It does
 * not validate: recovery compares the result against a replay instead.
 */
export function fromMatchStateRecord(record: MatchState): { state: InningsState; config: InningsConfig } {
  return {
    state: {
      matchId: record.matchId,
      loopNo: record.loopNo,
      innings: record.innings,
      runs: record.runs,
      wickets: record.wickets,
      legalBalls: record.legalBalls,
      strikerId: record.strikerId,
      nonStrikerId: record.nonStrikerId,
      currentBowlerId: record.currentBowlerId,
      previousBowlerId: record.previousBowlerId,
      lastSeq: record.lastSeq,
      dismissedBatterIds: [...record.dismissedBatterIds],
      isCompleted: record.isCompleted,
      target: record.target,
    },
    config: { maxLegalBalls: record.maxLegalBalls, maxWickets: record.maxWickets },
  };
}

/** Every MatchState column stored as a PostgreSQL INTEGER. */
function integerColumns(state: InningsState, config: InningsConfig): [string, number | null][] {
  return [
    ["loopNo", state.loopNo],
    ["innings", state.innings],
    ["runs", state.runs],
    ["wickets", state.wickets],
    ["legalBalls", state.legalBalls],
    ["lastSeq", state.lastSeq],
    ["target", state.target],
    ["maxLegalBalls", config.maxLegalBalls],
    ["maxWickets", config.maxWickets],
  ];
}

/**
 * Only an open innings that passes the engine's checks, the simulator's
 * numbering and roster rules, and the database's INTEGER range is ever
 * persisted. (The transition to the next innings is saved together with the
 * ball that ended the previous one, so a completed state never is.)
 */
function assertPersistable(state: InningsState, config: InningsConfig): void {
  if (state.isCompleted) {
    throw new SimulatorStateError("INVALID_RECORD", "A completed innings state is never persisted");
  }
  try {
    validateInningsState(state, config);
  } catch (error) {
    throw new SimulatorStateError("INVALID_RECORD", "The scoring engine rejects this innings state", { cause: error });
  }
  const violation = simulatorRuleViolation(state) ?? rosterViolation(state);
  if (violation !== null) throw new SimulatorStateError("INVALID_RECORD", `Cannot persist the innings state: ${violation}`);
  // The engine has already checked these are non-negative integers.
  const tooLarge = integerColumns(state, config).find(([, value]) => value !== null && value > INT4_MAX);
  if (tooLarge !== undefined) {
    throw new SimulatorStateError("INVALID_RECORD", `${tooLarge[0]} = ${tooLarge[1]} does not fit a PostgreSQL INTEGER`);
  }
}

export function toMatchStateUpdateData(state: InningsState, config: InningsConfig): MatchStateUpdateData {
  assertPersistable(state, config);
  return {
    loopNo: state.loopNo,
    innings: state.innings,
    runs: state.runs,
    wickets: state.wickets,
    legalBalls: state.legalBalls,
    strikerId: state.strikerId,
    nonStrikerId: state.nonStrikerId,
    currentBowlerId: state.currentBowlerId,
    previousBowlerId: state.previousBowlerId,
    dismissedBatterIds: [...state.dismissedBatterIds],
    target: state.target,
    isCompleted: state.isCompleted,
    lastSeq: state.lastSeq,
    maxLegalBalls: config.maxLegalBalls,
    maxWickets: config.maxWickets,
  };
}

export function toMatchStateCreateData(state: InningsState, config: InningsConfig): MatchStateCreateData {
  return { matchId: state.matchId, ...toMatchStateUpdateData(state, config) };
}

// ---------------------------------------------------------------------------
// Ball
// ---------------------------------------------------------------------------

/** Legal balls bowled in the innings before this delivery. */
function legalBallsBefore(d: Delivery): number {
  return d.legalBallsAfter - (isLegalDelivery(d) ? 1 : 0);
}

/** Display ball number within the over: legalBallsBefore % 6 + 1. */
export function ballInOver(d: Delivery): number {
  return (legalBallsBefore(d) % BALLS_PER_OVER) + 1;
}

/** Every Ball column, summary columns computed from the delivery. */
export function toBallCreateData(d: Delivery): BallCreateData {
  return {
    matchId: d.matchId,
    seq: d.seq,
    loopNo: d.loopNo,
    innings: d.innings,
    over: d.over,
    ballInOver: ballInOver(d),

    batterRuns: d.runsBat,
    extraRuns: d.widePenalty + d.wideCompletedRuns + d.noBallPenalty + d.byeRuns + d.legByeRuns,
    totalRuns: teamRunsAdded(d),
    isWicket: d.wicketType !== null,
    isLegal: isLegalDelivery(d),
    dismissalType: d.wicketType === null ? null : wicketTypeToDismissal(d.wicketType),
    extraType: deriveExtraType(d),

    strikerId: d.strikerId,
    nonStrikerId: d.nonStrikerId,
    bowlerId: d.bowlerId,
    widePenalty: d.widePenalty,
    wideCompletedRuns: d.wideCompletedRuns,
    noBallPenalty: d.noBallPenalty,
    byeRuns: d.byeRuns,
    legByeRuns: d.legByeRuns,
    playerOutId: d.playerOutId,
    nextBatterId: d.nextBatterId,

    runsAfter: d.runsAfter,
    wicketsAfter: d.wicketsAfter,
    legalBallsAfter: d.legalBallsAfter,
  };
}

function penalty(record: Ball, column: "widePenalty" | "noBallPenalty"): 0 | 1 {
  const value = record[column];
  if (value !== 0 && value !== 1) {
    throw invalidBall(record, `${column} must be 0 or 1, got ${value}`);
  }
  return value;
}

function invalidBall(record: Ball, message: string): SimulatorStateError {
  return new SimulatorStateError("INVALID_RECORD", `Ball ${record.matchId}#${record.seq}: ${message}`);
}

/**
 * Reads a Ball row as the engine's Delivery. The summary columns are not part
 * of the Delivery; they are checked to agree with it, so a row whose summary
 * and detail columns disagree is rejected instead of trusted.
 */
export function fromBallRecord(record: Ball): Delivery {
  if (record.extraType === "PENALTY") {
    throw new SimulatorStateError(
      "UNSUPPORTED_EXTRA_TYPE",
      `Ball ${record.matchId}#${record.seq}: extra type PENALTY is not supported by the scoring engine`,
    );
  }
  const delivery: Delivery = {
    matchId: record.matchId,
    seq: record.seq,
    loopNo: record.loopNo,
    innings: record.innings,
    over: record.over,
    strikerId: record.strikerId,
    nonStrikerId: record.nonStrikerId,
    bowlerId: record.bowlerId,
    runsBat: record.batterRuns,
    widePenalty: penalty(record, "widePenalty"),
    wideCompletedRuns: record.wideCompletedRuns,
    noBallPenalty: penalty(record, "noBallPenalty"),
    byeRuns: record.byeRuns,
    legByeRuns: record.legByeRuns,
    wicketType: record.dismissalType === null ? null : dismissalToWicketType(record.dismissalType),
    playerOutId: record.playerOutId,
    nextBatterId: record.nextBatterId,
    runsAfter: record.runsAfter,
    wicketsAfter: record.wicketsAfter,
    legalBallsAfter: record.legalBallsAfter,
  };

  if (legalBallsBefore(delivery) < 0) {
    throw invalidBall(record, "legalBallsAfter is lower than the delivery's own legal ball");
  }
  const expected = toBallCreateData(delivery);
  for (const column of ["ballInOver", "extraRuns", "totalRuns", "isWicket", "isLegal", "extraType"] as const) {
    if (record[column] !== expected[column]) {
      throw invalidBall(record, `${column} is ${String(record[column])}, expected ${String(expected[column])}`);
    }
  }
  return delivery;
}

/** The stored input part of a Delivery: what replay feeds to the engine. */
export function toDeliveryInput(d: Delivery): DeliveryInput {
  const { runsAfter: _runs, wicketsAfter: _wickets, legalBallsAfter: _balls, ...input } = d;
  return input;
}
