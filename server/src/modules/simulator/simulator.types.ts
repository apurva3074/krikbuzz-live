/**
 * Types for the cricket delivery generator (see simulator.generator.ts).
 */
import type { InningsConfig } from "../scoring/scoring.types.js";

/**
 * A source of randomness: returns a number in [0, 1), like `Math.random`.
 * Tests pass a seeded function (see simulator.random.ts) for determinism.
 */
export type RandomFn = () => number;

/** The players available to one innings. */
export interface InningsRoster {
  /**
   * Batting side in batting order. Incoming batters are taken from here: the
   * first one who is neither at the crease nor dismissed.
   */
  battingOrder: readonly string[];
  /** Bowling side's bowlers; at least two, so overs can alternate. */
  bowlers: readonly string[];
}

/**
 * Relative weights of the top-level outcome of a delivery. Only the ratios
 * matter; they need not sum to any particular total.
 */
export interface OutcomeWeights {
  dot: number;
  single: number;
  double: number;
  triple: number;
  four: number;
  six: number;
  bye: number;
  legBye: number;
  wide: number;
  noBall: number;
  /** A dismissal on a legal delivery (bowled, caught, lbw, run out, ...). */
  wicket: number;
}

export interface DeliveryGeneratorOptions {
  /** The same config that will be passed to `applyDelivery`. */
  config: InningsConfig;
  roster: InningsRoster;
  random: RandomFn;
  /** Defaults to `DEFAULT_OUTCOME_WEIGHTS`. */
  weights?: OutcomeWeights;
}
