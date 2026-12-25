import { BALLS_PER_OVER, isLegalDelivery, teamRunsAdded } from "../scoring/scoring.engine.js";
import type { DeliveryInput, InningsConfig, InningsState, WicketType } from "../scoring/scoring.types.js";
import { DEFAULT_OUTCOME_WEIGHTS } from "./simulator.config.js";
import { DeliveryGeneratorError } from "./simulator.errors.js";
import type { DeliveryGeneratorOptions, InningsRoster, OutcomeWeights, RandomFn } from "./simulator.types.js";

/**
 * Generates random but valid cricket deliveries for the scoring engine.
 *
 * `generateDelivery` reads the innings state and returns a `DeliveryInput`
 * that `applyDelivery` accepts for that state. It is pure apart from the
 * injected random function: no timers, I/O or `Math.random`, and it never
 * mutates its arguments. The same state, options and random sequence always
 * produce the same delivery.
 */

type Weighted<T> = readonly (readonly [T, number])[];

/** Who is dismissed: always the striker, except in some run-outs. */
type OutEnd = "striker" | "nonStriker";

/** What happened on the ball, before players are attached. */
interface BallEvent {
  runsBat: number;
  widePenalty: 0 | 1;
  wideCompletedRuns: number;
  noBallPenalty: 0 | 1;
  byeRuns: number;
  legByeRuns: number;
  wicketType: WicketType | null;
  out: OutEnd | null;
}

const NO_EVENT: BallEvent = {
  runsBat: 0,
  widePenalty: 0,
  wideCompletedRuns: 0,
  noBallPenalty: 0,
  byeRuns: 0,
  legByeRuns: 0,
  wicketType: null,
  out: null,
};

// Second-stage distributions (relative weights).

/** Dismissal type on a legal delivery. */
const LEGAL_WICKETS: Weighted<WicketType> = [
  ["caught", 55],
  ["bowled", 20],
  ["lbw", 13],
  ["runOut", 8],
  ["stumped", 3],
  ["hitWicket", 1],
];

/** Runs completed before a run-out on a legal delivery (never a boundary). */
const RUN_OUT_RUNS: Weighted<number> = [
  [0, 50],
  [1, 35],
  [2, 12],
  [3, 3],
];

const BYE_RUNS: Weighted<number> = [
  [1, 70],
  [2, 10],
  [4, 20],
];

const LEG_BYE_RUNS: Weighted<number> = [
  [1, 75],
  [2, 10],
  [4, 15],
];

type WideKind = "plain" | "ran1" | "ran2" | "boundary" | "stumped" | "runOut";
const WIDE_KINDS: Weighted<WideKind> = [
  ["plain", 82],
  ["ran1", 8],
  ["ran2", 2],
  ["boundary", 4],
  ["stumped", 3],
  ["runOut", 1],
];

type NoBallKind = "bat0" | "bat1" | "bat2" | "bat4" | "bat6" | "bye1" | "legBye1" | "runOut";
const NO_BALL_KINDS: Weighted<NoBallKind> = [
  ["bat0", 45],
  ["bat1", 25],
  ["bat2", 6],
  ["bat4", 14],
  ["bat6", 5],
  ["bye1", 2],
  ["legBye1", 2],
  ["runOut", 1],
];

/** Bat runs completed before a run-out off a no-ball. */
const NO_BALL_RUN_OUT_RUNS: Weighted<number> = [
  [0, 50],
  [1, 40],
  [2, 10],
];

const OUT_END: Weighted<OutEnd> = [
  ["striker", 1],
  ["nonStriker", 1],
];

// ---------------------------------------------------------------------------
// Randomness
// ---------------------------------------------------------------------------

/** One draw from the injected random function, checked to be in [0, 1). */
function draw(random: RandomFn): number {
  const value = random();
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value >= 1) {
    throw new DeliveryGeneratorError("INVALID_RANDOM", `random() must return a number in [0, 1), got ${String(value)}`);
  }
  return value;
}

function pickWeighted<T>(random: RandomFn, entries: Weighted<T>): T {
  const total = entries.reduce((sum, [, weight]) => sum + weight, 0);
  let point = draw(random) * total;
  for (const [value, weight] of entries) {
    if (point < weight) return value;
    point -= weight;
  }
  // Floating-point rounding can leave `point` a hair above the last weight.
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    if (entries[i]![1] > 0) return entries[i]![0];
  }
  throw new DeliveryGeneratorError("INVALID_WEIGHTS", "No outcome has a positive weight");
}

function pickOne<T>(random: RandomFn, values: readonly T[]): T {
  return values[Math.floor(draw(random) * values.length)]!;
}

// ---------------------------------------------------------------------------
// Option validation
// ---------------------------------------------------------------------------

const OUTCOMES = Object.keys(DEFAULT_OUTCOME_WEIGHTS) as (keyof OutcomeWeights)[];

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

function validateConfig(config: InningsConfig): void {
  if (!isPositiveInteger(config.maxLegalBalls) || !isPositiveInteger(config.maxWickets)) {
    throw new DeliveryGeneratorError("INVALID_CONFIG", "maxLegalBalls and maxWickets must be positive integers");
  }
}

/**
 * The roster must let every innings finish: with `maxWickets + 1` batters
 * there is always an incoming batter while the innings goes on, and with two
 * bowlers there is always one who did not bowl the previous over. Bowlers
 * may not bat, so a bowler is never at the crease.
 */
function validateRoster(roster: InningsRoster, config: InningsConfig): void {
  const { battingOrder, bowlers } = roster;
  if (!Array.isArray(battingOrder) || !Array.isArray(bowlers)) {
    throw new DeliveryGeneratorError("INVALID_ROSTER", "battingOrder and bowlers must be arrays");
  }
  const all = [...battingOrder, ...bowlers];
  if (!all.every(isNonEmptyString)) {
    throw new DeliveryGeneratorError("INVALID_ROSTER", "Player ids must be non-empty strings");
  }
  if (new Set(all).size !== all.length) {
    throw new DeliveryGeneratorError("INVALID_ROSTER", "Player ids must be unique, and bowlers cannot bat");
  }
  if (battingOrder.length < config.maxWickets + 1) {
    throw new DeliveryGeneratorError("INVALID_ROSTER", `battingOrder needs at least ${config.maxWickets + 1} batters`);
  }
  if (bowlers.length < 2) {
    throw new DeliveryGeneratorError("INVALID_ROSTER", "At least two bowlers are required");
  }
}

/**
 * The state's players must come from the roster: both batters from the
 * batting order and any assigned bowler from the bowlers. A null bowler
 * (before the first ball, or between overs) is valid.
 */
function validateRosterState(state: InningsState, roster: InningsRoster): void {
  if (!roster.battingOrder.includes(state.strikerId)) {
    throw new DeliveryGeneratorError("INVALID_ROSTER", "The striker is not in the roster's batting order");
  }
  if (!roster.battingOrder.includes(state.nonStrikerId)) {
    throw new DeliveryGeneratorError("INVALID_ROSTER", "The non-striker is not in the roster's batting order");
  }
  if (state.currentBowlerId !== null && !roster.bowlers.includes(state.currentBowlerId)) {
    throw new DeliveryGeneratorError("INVALID_ROSTER", "The current bowler is not one of the roster's bowlers");
  }
  if (state.previousBowlerId !== null && !roster.bowlers.includes(state.previousBowlerId)) {
    throw new DeliveryGeneratorError("INVALID_ROSTER", "The previous bowler is not one of the roster's bowlers");
  }
}

function validateWeights(weights: OutcomeWeights): Weighted<keyof OutcomeWeights> {
  const entries = OUTCOMES.map((outcome) => [outcome, weights[outcome]] as const);
  if (!entries.every(([, w]) => typeof w === "number" && Number.isFinite(w) && w >= 0)) {
    throw new DeliveryGeneratorError("INVALID_WEIGHTS", "Outcome weights must be finite, non-negative numbers");
  }
  if (!entries.some(([, w]) => w > 0)) {
    throw new DeliveryGeneratorError("INVALID_WEIGHTS", "At least one outcome weight must be positive");
  }
  // Individually finite weights can still overflow to Infinity when summed.
  const total = entries.reduce((sum, [, w]) => sum + w, 0);
  if (!Number.isFinite(total) || total <= 0) {
    throw new DeliveryGeneratorError("INVALID_WEIGHTS", "The total of the outcome weights must be finite and positive");
  }
  return entries;
}

// ---------------------------------------------------------------------------
// Delivery generation
// ---------------------------------------------------------------------------

function generateEvent(random: RandomFn, outcomes: Weighted<keyof OutcomeWeights>): BallEvent {
  switch (pickWeighted(random, outcomes)) {
    case "dot":
      return NO_EVENT;
    case "single":
      return { ...NO_EVENT, runsBat: 1 };
    case "double":
      return { ...NO_EVENT, runsBat: 2 };
    case "triple":
      return { ...NO_EVENT, runsBat: 3 };
    case "four":
      return { ...NO_EVENT, runsBat: 4 };
    case "six":
      return { ...NO_EVENT, runsBat: 6 };
    case "bye":
      return { ...NO_EVENT, byeRuns: pickWeighted(random, BYE_RUNS) };
    case "legBye":
      return { ...NO_EVENT, legByeRuns: pickWeighted(random, LEG_BYE_RUNS) };
    case "wide":
      return generateWide(random);
    case "noBall":
      return generateNoBall(random);
    case "wicket":
      return generateLegalWicket(random);
  }
}

/**
 * Bowled, caught, lbw, stumped and hit wicket dismiss the striker with no
 * runs; a run-out may follow up to three completed runs and dismiss either
 * batter.
 */
function generateLegalWicket(random: RandomFn): BallEvent {
  const wicketType = pickWeighted(random, LEGAL_WICKETS);
  if (wicketType !== "runOut") return { ...NO_EVENT, wicketType, out: "striker" };
  return {
    ...NO_EVENT,
    runsBat: pickWeighted(random, RUN_OUT_RUNS),
    wicketType,
    out: pickWeighted(random, OUT_END),
  };
}

/** A wide never has bat runs, byes or leg-byes, only completed runs. */
function generateWide(random: RandomFn): BallEvent {
  const wide: BallEvent = { ...NO_EVENT, widePenalty: 1 };
  switch (pickWeighted(random, WIDE_KINDS)) {
    case "plain":
      return wide;
    case "ran1":
      return { ...wide, wideCompletedRuns: 1 };
    case "ran2":
      return { ...wide, wideCompletedRuns: 2 };
    case "boundary":
      return { ...wide, wideCompletedRuns: 4 };
    case "stumped":
      // Stumped ends the ball at once: no completed runs.
      return { ...wide, wicketType: "stumped", out: "striker" };
    case "runOut":
      return {
        ...wide,
        wideCompletedRuns: pickOne(random, [0, 1]),
        wicketType: "runOut",
        out: pickWeighted(random, OUT_END),
      };
  }
}

/** Off a no-ball the only dismissal is a run-out, never after a boundary. */
function generateNoBall(random: RandomFn): BallEvent {
  const noBall: BallEvent = { ...NO_EVENT, noBallPenalty: 1 };
  switch (pickWeighted(random, NO_BALL_KINDS)) {
    case "bat0":
      return noBall;
    case "bat1":
      return { ...noBall, runsBat: 1 };
    case "bat2":
      return { ...noBall, runsBat: 2 };
    case "bat4":
      return { ...noBall, runsBat: 4 };
    case "bat6":
      return { ...noBall, runsBat: 6 };
    case "bye1":
      return { ...noBall, byeRuns: 1 };
    case "legBye1":
      return { ...noBall, legByeRuns: 1 };
    case "runOut":
      return {
        ...noBall,
        runsBat: pickWeighted(random, NO_BALL_RUN_OUT_RUNS),
        wicketType: "runOut",
        out: pickWeighted(random, OUT_END),
      };
  }
}

/**
 * The over's bowler mid-over (also when a wide or no-ball has opened it);
 * between overs, a random roster bowler other than the previous over's.
 */
function chooseBowler(state: InningsState, roster: InningsRoster, random: RandomFn): string {
  if (state.currentBowlerId !== null) return state.currentBowlerId;
  const eligible = roster.bowlers.filter(
    (id) => id !== state.previousBowlerId && id !== state.strikerId && id !== state.nonStrikerId,
  );
  if (eligible.length === 0) {
    throw new DeliveryGeneratorError("NO_ELIGIBLE_BOWLER", "No roster bowler may bowl the next over");
  }
  return pickOne(random, eligible);
}

/** The first batter in the batting order not at the crease or dismissed. */
function chooseNextBatter(state: InningsState, roster: InningsRoster): string {
  const next = roster.battingOrder.find(
    (id) => id !== state.strikerId && id !== state.nonStrikerId && !state.dismissedBatterIds.includes(id),
  );
  if (next === undefined) {
    throw new DeliveryGeneratorError("NO_NEXT_BATTER", "No batter in the batting order is available");
  }
  return next;
}

/** Mirrors the engine's end conditions for the state after `input`. */
function inningsEndsAfter(state: InningsState, input: DeliveryInput, config: InningsConfig): boolean {
  const runs = state.runs + teamRunsAdded(input);
  const wickets = state.wickets + (input.wicketType === null ? 0 : 1);
  const legalBalls = state.legalBalls + (isLegalDelivery(input) ? 1 : 0);
  return (
    wickets >= config.maxWickets ||
    legalBalls >= config.maxLegalBalls ||
    (state.target !== null && runs >= state.target)
  );
}

/**
 * Generates the next delivery of an innings in progress. Throws
 * `DeliveryGeneratorError` if the innings is completed or the options are
 * invalid. For a valid state the result is always accepted by
 * `applyDelivery(state, result, options.config)`.
 */
export function generateDelivery(state: InningsState, options: DeliveryGeneratorOptions): DeliveryInput {
  const { config, roster, random } = options;
  if (state.isCompleted) {
    throw new DeliveryGeneratorError("INNINGS_COMPLETED", "The innings is already completed");
  }
  validateConfig(config);
  validateRoster(roster, config);
  validateRosterState(state, roster);
  const outcomes = validateWeights(options.weights ?? DEFAULT_OUTCOME_WEIGHTS);

  const bowlerId = chooseBowler(state, roster, random);
  const { out, ...event } = generateEvent(random, outcomes);

  const input: DeliveryInput = {
    matchId: state.matchId,
    seq: state.lastSeq + 1,
    loopNo: state.loopNo,
    innings: state.innings,
    over: Math.floor(state.legalBalls / BALLS_PER_OVER),
    strikerId: state.strikerId,
    nonStrikerId: state.nonStrikerId,
    bowlerId,
    ...event,
    playerOutId: out === null ? null : out === "striker" ? state.strikerId : state.nonStrikerId,
    nextBatterId: null,
  };

  // A wicket needs an incoming batter only if the innings goes on.
  if (input.wicketType !== null && !inningsEndsAfter(state, input, config)) {
    input.nextBatterId = chooseNextBatter(state, roster);
  }
  return input;
}
