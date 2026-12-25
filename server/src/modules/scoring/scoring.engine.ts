import { ScoringError } from "./scoring.errors.js";
import type {
  ApplyDeliveryResult,
  BowlerFigures,
  Delivery,
  DeliveryInput,
  InningsConfig,
  InningsState,
  WicketType,
} from "./scoring.types.js";

/**
 * Pure cricket scoring engine: `applyDelivery` validates one delivery against
 * the current innings state and returns the next state plus the delivery with
 * its running totals. It never mutates its arguments and has no I/O, so
 * replaying stored `DeliveryInput`s always reproduces the same state.
 */

export const BALLS_PER_OVER = 6;

const WICKET_TYPES: ReadonlySet<WicketType> = new Set<WicketType>([
  "bowled",
  "caught",
  "lbw",
  "stumped",
  "hitWicket",
  "runOut",
]);

/** Dismissals allowed off a wide. */
const WIDE_WICKETS: ReadonlySet<WicketType> = new Set<WicketType>(["stumped", "hitWicket", "runOut"]);
/** Dismissals allowed off a no-ball. */
const NO_BALL_WICKETS: ReadonlySet<WicketType> = new Set<WicketType>(["runOut"]);

// ---------------------------------------------------------------------------
// Per-delivery calculations
// ---------------------------------------------------------------------------

/** Runs added to the team total. */
export function teamRunsAdded(d: DeliveryInput): number {
  return d.runsBat + d.widePenalty + d.wideCompletedRuns + d.noBallPenalty + d.byeRuns + d.legByeRuns;
}

/** Runs charged to the bowler: byes and leg-byes are excluded. */
export function bowlerRunsConceded(d: DeliveryInput): number {
  return d.runsBat + d.widePenalty + d.wideCompletedRuns + d.noBallPenalty;
}

/**
 * Runs the batters actually ran, which decide strike rotation. Penalty runs
 * never count, and a 4 or 6 off the bat is a boundary, not a run taken.
 */
export function completedRunningRuns(d: DeliveryInput): number {
  const batRunsRun = d.runsBat === 4 || d.runsBat === 6 ? 0 : d.runsBat;
  return batRunsRun + d.wideCompletedRuns + d.byeRuns + d.legByeRuns;
}

/** Wides and no-balls are not legal deliveries. */
export function isLegalDelivery(d: DeliveryInput): boolean {
  return d.widePenalty === 0 && d.noBallPenalty === 0;
}

/** Counts as a ball faced by the striker: everything except a wide. */
export function isBallFaced(d: DeliveryInput): boolean {
  return d.widePenalty === 0;
}

/** A wicket credited to the bowler: any dismissal except a run-out. */
export function isBowlerWicket(d: DeliveryInput): boolean {
  return d.wicketType !== null && d.wicketType !== "runOut";
}

/** Bowling figures for one bowler, derived from stored deliveries. */
export function deriveBowlerFigures(deliveries: readonly DeliveryInput[], bowlerId: string): BowlerFigures {
  const figures: BowlerFigures = { legalBalls: 0, runsConceded: 0, wickets: 0 };
  for (const d of deliveries) {
    if (d.bowlerId !== bowlerId) continue;
    if (isLegalDelivery(d)) figures.legalBalls += 1;
    figures.runsConceded += bowlerRunsConceded(d);
    if (isBowlerWicket(d)) figures.wickets += 1;
  }
  return figures;
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function isPositiveInteger(value: unknown): value is number {
  return isNonNegativeInteger(value) && value > 0;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function validateConfig(config: InningsConfig): void {
  if (!isPositiveInteger(config.maxLegalBalls) || !isPositiveInteger(config.maxWickets)) {
    throw new ScoringError("INVALID_CONFIG", "maxLegalBalls and maxWickets must be positive integers");
  }
}

function invalidState(message: string): ScoringError {
  return new ScoringError("INVALID_STATE", `Invalid innings state: ${message}`);
}

/**
 * Structural checks that hold for every state the engine can produce,
 * completed or not.
 */
function validateState(state: InningsState, config: InningsConfig): void {
  if (!isNonEmptyString(state.matchId)) throw invalidState("matchId is required");
  if (!isNonNegativeInteger(state.loopNo) || !isNonNegativeInteger(state.innings)) {
    throw invalidState("loopNo and innings must be non-negative integers");
  }
  const counters = [state.runs, state.wickets, state.legalBalls, state.lastSeq];
  if (!counters.every(isNonNegativeInteger)) {
    throw invalidState("runs, wickets, legalBalls and lastSeq must be non-negative integers");
  }
  // Every legal ball is a delivery with its own seq.
  if (state.lastSeq < state.legalBalls) throw invalidState("lastSeq is lower than legalBalls");
  if (state.wickets > config.maxWickets) throw invalidState("wickets exceed maxWickets");
  if (state.legalBalls > config.maxLegalBalls) throw invalidState("legalBalls exceed maxLegalBalls");
  if (typeof state.isCompleted !== "boolean") throw invalidState("isCompleted must be a boolean");
  if (state.target !== null && !isPositiveInteger(state.target)) {
    throw invalidState("target must be null or a positive integer");
  }
  validateCreaseState(state);
  validateBowlerState(state);
}

function validateCreaseState(state: InningsState): void {
  if (!isNonEmptyString(state.strikerId) || !isNonEmptyString(state.nonStrikerId)) {
    throw invalidState("strikerId and nonStrikerId are required");
  }
  if (state.strikerId === state.nonStrikerId) {
    throw invalidState("striker and non-striker must be different players");
  }
  const dismissed = state.dismissedBatterIds;
  if (!Array.isArray(dismissed) || !dismissed.every(isNonEmptyString)) {
    throw invalidState("dismissedBatterIds must be a list of player ids");
  }
  if (new Set(dismissed).size !== dismissed.length) {
    throw invalidState("a batter is listed as dismissed more than once");
  }
  if (dismissed.length !== state.wickets) {
    throw invalidState("dismissedBatterIds must hold one batter per wicket");
  }
}

/**
 * The bowler fields follow from legalBalls: during the first over there is
 * no previous bowler, after it there always is; mid-over there is always a
 * current bowler (between overs it is null, or set once a wide or no-ball
 * has opened the next over), and it is never the previous over's bowler.
 */
function validateBowlerState(state: InningsState): void {
  const { currentBowlerId: current, previousBowlerId: previous } = state;
  if ((current !== null && !isNonEmptyString(current)) || (previous !== null && !isNonEmptyString(previous))) {
    throw invalidState("bowler ids must be null or non-empty strings");
  }
  if (state.legalBalls % BALLS_PER_OVER !== 0 && current === null) {
    throw invalidState("an over is in progress but currentBowlerId is null");
  }
  if (state.legalBalls < BALLS_PER_OVER ? previous !== null : previous === null) {
    throw invalidState("previousBowlerId must be set exactly when an over has been completed");
  }
  if (current !== null && current === previous) {
    throw invalidState("currentBowlerId cannot equal previousBowlerId");
  }
  if (current !== null && (current === state.strikerId || current === state.nonStrikerId)) {
    throw invalidState("the current bowler cannot be one of the batters");
  }
}

/**
 * Checks for an innings still in play. A finished innings may legitimately
 * keep a dismissed batter at the crease (the last wicket has no
 * replacement), so these only run once completion has been ruled out.
 */
function validateOpenInnings(state: InningsState, config: InningsConfig): void {
  if (inningsEndsAt(state.runs, state.wickets, state.legalBalls, state, config)) {
    throw invalidState("the innings has reached an end condition but is not marked completed");
  }
  if (state.dismissedBatterIds.includes(state.strikerId) || state.dismissedBatterIds.includes(state.nonStrikerId)) {
    throw invalidState("a dismissed batter is still at the crease");
  }
}

/**
 * A completed innings must have ended for a supported reason. Crease checks
 * are deliberately skipped: the last dismissed batter may remain there.
 */
function validateEndConditionMet(state: InningsState, config: InningsConfig): void {
  if (!inningsEndsAt(state.runs, state.wickets, state.legalBalls, state, config)) {
    throw invalidState("the innings is marked completed but meets no end condition");
  }
}

/**
 * Validates an innings state on its own, exactly as `applyDelivery` does
 * before it looks at a delivery: the config, the structural checks, then the
 * open- or completed-innings checks that match `state.isCompleted`. Throws
 * `ScoringError` (`INVALID_CONFIG` or `INVALID_STATE`); never mutates.
 */
export function validateInningsState(state: InningsState, config: InningsConfig): void {
  validateConfig(config);
  validateState(state, config);
  if (state.isCompleted) {
    validateEndConditionMet(state, config);
  } else {
    validateOpenInnings(state, config);
  }
}

/**
 * Validates a finished innings: everything `validateInningsState` checks,
 * and the state must be marked completed. Throws `ScoringError`
 * (`INVALID_CONFIG` or `INVALID_STATE`); never mutates.
 */
export function validateCompletedInnings(state: InningsState, config: InningsConfig): void {
  validateConfig(config);
  validateState(state, config);
  if (!state.isCompleted) throw invalidState("the innings is not marked completed");
  validateEndConditionMet(state, config);
}

/** Is the delivery for this innings, in order, at the right over and crease? */
function validatePosition(state: InningsState, input: DeliveryInput): void {
  if (input.matchId !== state.matchId || input.loopNo !== state.loopNo || input.innings !== state.innings) {
    throw new ScoringError("CONTEXT_MISMATCH", "Delivery is for a different match, loop or innings");
  }
  if (!Number.isInteger(input.seq) || input.seq !== state.lastSeq + 1) {
    throw new ScoringError("INVALID_SEQUENCE", `Expected seq ${state.lastSeq + 1}, got ${input.seq}`);
  }
  const expectedOver = Math.floor(state.legalBalls / BALLS_PER_OVER);
  if (!Number.isInteger(input.over) || input.over !== expectedOver) {
    throw new ScoringError("WRONG_OVER", `Expected over ${expectedOver}, got ${input.over}`);
  }
  if (input.strikerId !== state.strikerId || input.nonStrikerId !== state.nonStrikerId) {
    throw new ScoringError("BATTER_MISMATCH", "Striker and non-striker do not match the innings state");
  }
}

function validateRunValues(input: DeliveryInput): void {
  const counts = [input.runsBat, input.wideCompletedRuns, input.byeRuns, input.legByeRuns];
  if (!counts.every(isNonNegativeInteger)) {
    throw new ScoringError("INVALID_RUNS", "Run values must be non-negative integers");
  }
  const penalties: unknown[] = [input.widePenalty, input.noBallPenalty];
  if (!penalties.every((p) => p === 0 || p === 1)) {
    throw new ScoringError("INVALID_RUNS", "widePenalty and noBallPenalty must be 0 or 1");
  }
}

function validateExtras(input: DeliveryInput): void {
  const isWide = input.widePenalty === 1;
  if (isWide && input.noBallPenalty === 1) {
    throw new ScoringError("INVALID_EXTRAS", "A delivery cannot be both a wide and a no-ball");
  }
  if (input.byeRuns > 0 && input.legByeRuns > 0) {
    throw new ScoringError("INVALID_EXTRAS", "Byes and leg-byes cannot occur together");
  }
  if (isWide && (input.runsBat > 0 || input.byeRuns > 0 || input.legByeRuns > 0)) {
    throw new ScoringError("INVALID_EXTRAS", "A wide cannot include bat runs, byes or leg-byes");
  }
  if (!isWide && input.wideCompletedRuns > 0) {
    throw new ScoringError("INVALID_EXTRAS", "wideCompletedRuns requires a wide");
  }
  if ((input.byeRuns > 0 || input.legByeRuns > 0) && input.runsBat > 0) {
    throw new ScoringError("INVALID_EXTRAS", "Byes and leg-byes require runsBat = 0");
  }
}

/**
 * Between overs (`currentBowlerId` is null) any bowler but the previous
 * over's may start the new over; mid-over the bowler must not change.
 */
function validateBowler(state: InningsState, input: DeliveryInput): void {
  if (!isNonEmptyString(input.bowlerId)) {
    throw new ScoringError("INVALID_BOWLER", "bowlerId is required");
  }
  if (input.bowlerId === input.strikerId || input.bowlerId === input.nonStrikerId) {
    throw new ScoringError("INVALID_BOWLER", "The bowler cannot be one of the batters");
  }
  if (state.currentBowlerId === null) {
    if (input.bowlerId === state.previousBowlerId) {
      throw new ScoringError("INVALID_BOWLER", "A bowler cannot bowl two consecutive overs");
    }
  } else if (input.bowlerId !== state.currentBowlerId) {
    throw new ScoringError("INVALID_BOWLER", "The bowler cannot change during an over");
  }
}

function validateWicket(input: DeliveryInput): void {
  const { wicketType, playerOutId } = input;
  if (wicketType === null) {
    if (playerOutId !== null) {
      throw new ScoringError("INVALID_WICKET", "playerOutId requires a wicketType");
    }
    return;
  }
  if (!WICKET_TYPES.has(wicketType)) {
    throw new ScoringError("INVALID_WICKET", `Unknown wicket type: ${String(wicketType)}`);
  }
  if (playerOutId !== input.strikerId && playerOutId !== input.nonStrikerId) {
    throw new ScoringError("INVALID_WICKET", "playerOutId must be one of the two current batters");
  }
  if (playerOutId === input.nonStrikerId && wicketType !== "runOut") {
    throw new ScoringError("INVALID_WICKET", "Only a run-out can dismiss the non-striker");
  }
  if (input.widePenalty === 1 && !WIDE_WICKETS.has(wicketType)) {
    throw new ScoringError("INVALID_WICKET", `A batter cannot be out ${wicketType} off a wide`);
  }
  if (input.noBallPenalty === 1 && !NO_BALL_WICKETS.has(wicketType)) {
    throw new ScoringError("INVALID_WICKET", `A batter cannot be out ${wicketType} off a no-ball`);
  }
  validateDismissalRuns(input, wicketType);
}

/**
 * Runs that can be scored on a dismissal ball (simplified rules):
 * - bowled, caught, lbw, stumped and hit wicket end the ball at once, so only
 *   penalty runs (a wide's or no-ball's 1) can be scored: no bat runs, byes,
 *   leg-byes or completed runs off a wide;
 * - a run-out may follow completed runs of any kind, but not a 4 or 6 off the
 *   bat, which this engine always treats as a boundary (ball dead).
 */
function validateDismissalRuns(input: DeliveryInput, wicketType: WicketType): void {
  if (wicketType === "runOut") {
    if (input.runsBat === 4 || input.runsBat === 6) {
      throw new ScoringError("INVALID_WICKET", "A run-out cannot follow a boundary off the bat");
    }
    return;
  }
  if (input.runsBat > 0 || input.byeRuns > 0 || input.legByeRuns > 0 || input.wideCompletedRuns > 0) {
    throw new ScoringError("INVALID_WICKET", `No runs can be completed on a ${wicketType} dismissal`);
  }
}

/** Checked once the outcome is known: a next batter only when play goes on. */
function validateNextBatter(state: InningsState, input: DeliveryInput, inningsEnds: boolean): void {
  const { nextBatterId } = input;
  if (input.wicketType === null || inningsEnds) {
    if (nextBatterId !== null) {
      throw new ScoringError(
        "INVALID_NEXT_BATTER",
        input.wicketType === null ? "nextBatterId requires a wicket" : "nextBatterId must be null when the innings ends",
      );
    }
    return;
  }
  if (!isNonEmptyString(nextBatterId)) {
    throw new ScoringError("INVALID_NEXT_BATTER", "A wicket requires nextBatterId unless the innings ends");
  }
  if (nextBatterId === input.strikerId || nextBatterId === input.nonStrikerId) {
    throw new ScoringError("INVALID_NEXT_BATTER", "nextBatterId must not be a batter already at the crease");
  }
  if (state.dismissedBatterIds.includes(nextBatterId)) {
    throw new ScoringError("INVALID_NEXT_BATTER", "nextBatterId has already been dismissed");
  }
}

// ---------------------------------------------------------------------------
// State transitions
// ---------------------------------------------------------------------------

interface Crease {
  strikerId: string;
  nonStrikerId: string;
}

function swapStrike(crease: Crease): Crease {
  return { strikerId: crease.nonStrikerId, nonStrikerId: crease.strikerId };
}

/** Puts `nextBatterId` in whichever position the dismissed batter now holds. */
function replaceBatter(crease: Crease, playerOutId: string, nextBatterId: string): Crease {
  return crease.strikerId === playerOutId
    ? { ...crease, strikerId: nextBatterId }
    : { ...crease, nonStrikerId: nextBatterId };
}

/**
 * Order: rotate for completed runs, replace the dismissed batter, then rotate
 * at the end of an over.
 *
 * When this delivery ends the innings, only the completed-run rotation is
 * applied: no incoming batter replaces a dismissed one (there is none) and
 * there is no over-end rotation. The final crease positions are therefore
 * informational only (they may still name the last dismissed batter); a
 * completed innings rejects every further delivery, so they are never used.
 */
function nextCrease(input: DeliveryInput, overEnds: boolean, inningsEnds: boolean): Crease {
  let crease: Crease = { strikerId: input.strikerId, nonStrikerId: input.nonStrikerId };
  if (completedRunningRuns(input) % 2 === 1) crease = swapStrike(crease);
  if (inningsEnds) return crease;
  if (input.playerOutId !== null && input.nextBatterId !== null) {
    crease = replaceBatter(crease, input.playerOutId, input.nextBatterId);
  }
  if (overEnds) crease = swapStrike(crease);
  return crease;
}

function inningsEndsAt(runs: number, wickets: number, legalBalls: number, state: InningsState, config: InningsConfig): boolean {
  return (
    wickets >= config.maxWickets ||
    legalBalls >= config.maxLegalBalls ||
    (state.target !== null && runs >= state.target)
  );
}

/**
 * Applies one delivery to an innings. Throws `ScoringError` if the delivery
 * is not valid for `state`; otherwise returns new objects and leaves every
 * argument untouched.
 */
export function applyDelivery(
  state: InningsState,
  input: DeliveryInput,
  config: InningsConfig,
): ApplyDeliveryResult {
  validateConfig(config);
  validateState(state, config);
  if (state.isCompleted) {
    validateEndConditionMet(state, config);
    throw new ScoringError("INNINGS_COMPLETED", "The innings is already completed");
  }
  validateOpenInnings(state, config);
  validatePosition(state, input);
  validateRunValues(input);
  validateExtras(input);
  validateBowler(state, input);
  validateWicket(input);

  const legal = isLegalDelivery(input);
  const runs = state.runs + teamRunsAdded(input);
  const wickets = state.wickets + (input.wicketType === null ? 0 : 1);
  const legalBalls = state.legalBalls + (legal ? 1 : 0);
  const overEnds = legal && legalBalls % BALLS_PER_OVER === 0;
  const isCompleted = inningsEndsAt(runs, wickets, legalBalls, state, config);

  validateNextBatter(state, input, isCompleted);

  const crease = nextCrease(input, overEnds, isCompleted);

  const nextState: InningsState = {
    ...state,
    runs,
    wickets,
    legalBalls,
    strikerId: crease.strikerId,
    nonStrikerId: crease.nonStrikerId,
    currentBowlerId: overEnds ? null : input.bowlerId,
    previousBowlerId: overEnds ? input.bowlerId : state.previousBowlerId,
    lastSeq: input.seq,
    // Always a new array; it grows only here, after every check has passed.
    dismissedBatterIds:
      input.playerOutId === null ? [...state.dismissedBatterIds] : [...state.dismissedBatterIds, input.playerOutId],
    isCompleted,
  };

  const delivery: Delivery = {
    ...input,
    runsAfter: runs,
    wicketsAfter: wickets,
    legalBallsAfter: legalBalls,
  };

  return { state: nextState, delivery };
}

/**
 * Rebuilds an innings from stored inputs by applying them in order from the
 * same initial state and config. Throws on the first invalid input.
 */
export function replayDeliveries(
  initial: InningsState,
  inputs: readonly DeliveryInput[],
  config: InningsConfig,
): { state: InningsState; deliveries: Delivery[] } {
  let state = initial;
  const deliveries: Delivery[] = [];
  for (const input of inputs) {
    const result = applyDelivery(state, input, config);
    state = result.state;
    deliveries.push(result.delivery);
  }
  return { state, deliveries };
}
