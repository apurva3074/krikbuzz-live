/**
 * Types for the pure cricket scoring engine (see scoring.engine.ts).
 *
 * `DeliveryInput` is what gets stored: it holds only what happened on the
 * ball. Everything derived (running totals) lives on `Delivery` and is always
 * computed by the engine, so replaying stored inputs reproduces the state.
 */

export type WicketType =
  | "bowled"
  | "caught"
  | "lbw"
  | "stumped"
  | "hitWicket"
  | "runOut";

export interface InningsConfig {
  /** Legal balls in the innings (e.g. 120 for 20 overs). */
  maxLegalBalls: number;
  /** Wickets that end the innings (e.g. 10). */
  maxWickets: number;
}

export interface DeliveryInput {
  matchId: string;
  /** Must equal `state.lastSeq + 1`. */
  seq: number;
  loopNo: number;
  innings: number;
  /** Zero-based; must equal `Math.floor(state.legalBalls / 6)`. */
  over: number;

  strikerId: string;
  nonStrikerId: string;
  bowlerId: string;

  runsBat: number;
  widePenalty: 0 | 1;
  /** Runs completed (or boundary) off a wide, excluding the 1-run penalty. */
  wideCompletedRuns: number;
  noBallPenalty: 0 | 1;
  byeRuns: number;
  legByeRuns: number;

  wicketType: WicketType | null;
  playerOutId: string | null;
  /** Required on a wicket unless the innings ends; otherwise null. */
  nextBatterId: string | null;
}

export interface Delivery extends DeliveryInput {
  runsAfter: number;
  wicketsAfter: number;
  legalBallsAfter: number;
}

export interface InningsState {
  matchId: string;
  loopNo: number;
  innings: number;
  runs: number;
  wickets: number;
  legalBalls: number;
  strikerId: string;
  nonStrikerId: string;
  /** Bowler of the over in progress; null between overs. */
  currentBowlerId: string | null;
  /** Bowler of the last completed over; may not bowl the next one. */
  previousBowlerId: string | null;
  lastSeq: number;
  /**
   * Every dismissed batter, in order of dismissal (one per wicket, so its
   * length always equals `wickets`). A dismissed batter cannot bat again.
   */
  dismissedBatterIds: readonly string[];
  isCompleted: boolean;
  /** Target team score to reach, or null when no target applies. */
  target: number | null;
}

export interface ApplyDeliveryResult {
  state: InningsState;
  delivery: Delivery;
}

/** Bowling figures derived from stored deliveries (never kept in state). */
export interface BowlerFigures {
  legalBalls: number;
  runsConceded: number;
  wickets: number;
}
