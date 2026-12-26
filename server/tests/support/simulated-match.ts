import { applyDelivery } from "../../src/modules/scoring/scoring.engine.js";
import type { Delivery, InningsConfig, InningsState } from "../../src/modules/scoring/scoring.types.js";
import { createDemoRoster, DEMO_INNINGS_CONFIG } from "../../src/modules/simulator/simulator.config.js";
import { generateDelivery } from "../../src/modules/simulator/simulator.generator.js";
import { nextInningsState, openingInningsState } from "../../src/modules/simulator/simulator.innings.js";
import { createSeededRandom } from "../../src/modules/simulator/simulator.random.js";

/**
 * A continuous demo match played through the real generator, scoring engine
 * and innings transitions (pure; no database).
 */
export interface SimulatedMatch {
  deliveries: Delivery[];
  /** `before[i]` is the open state the i-th delivery was played from. */
  before: InningsState[];
  /** Open state after the last delivery (completed innings moved on). */
  current: InningsState;
  /** Index of each delivery that completed an innings. */
  inningsEnds: number[];
}

export function simulateMatch(options: {
  matchId?: string;
  seed?: number;
  /** Stop after this many deliveries ... */
  deliveries?: number;
  /** ... or after this many completed innings, whichever comes first. */
  innings?: number;
  config?: InningsConfig;
}): SimulatedMatch {
  const config = options.config ?? DEMO_INNINGS_CONFIG;
  const random = createSeededRandom(options.seed ?? 1);
  const maxDeliveries = options.deliveries ?? Number.POSITIVE_INFINITY;
  const maxInnings = options.innings ?? Number.POSITIVE_INFINITY;
  const match: SimulatedMatch = { deliveries: [], before: [], current: openingInningsState({
    matchId: options.matchId ?? "m1", loopNo: 1, innings: 1, lastSeq: 0, target: null,
  }), inningsEnds: [] };

  while (match.deliveries.length < maxDeliveries && match.inningsEnds.length < maxInnings) {
    const state = match.current;
    const input = generateDelivery(state, { config, roster: createDemoRoster(state.innings), random });
    const result = applyDelivery(state, input, config);
    match.before.push(state);
    match.deliveries.push(result.delivery);
    if (result.state.isCompleted) {
      match.inningsEnds.push(match.deliveries.length - 1);
      match.current = nextInningsState(result.state, config);
    } else {
      match.current = result.state;
    }
  }
  return match;
}

export function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const key of Object.keys(value)) deepFreeze((value as Record<string, unknown>)[key]);
    Object.freeze(value);
  }
  return value;
}
