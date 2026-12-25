import { beforeAll, describe, expect, it } from "vitest";
import {
  applyDelivery,
  BALLS_PER_OVER,
  isLegalDelivery,
  replayDeliveries,
  teamRunsAdded,
} from "../../src/modules/scoring/scoring.engine.js";
import type { DeliveryInput, InningsConfig, InningsState } from "../../src/modules/scoring/scoring.types.js";
import { createDemoRoster } from "../../src/modules/simulator/simulator.config.js";
import { generateDelivery } from "../../src/modules/simulator/simulator.generator.js";
import { createSeededRandom } from "../../src/modules/simulator/simulator.random.js";
import type { InningsRoster, RandomFn } from "../../src/modules/simulator/simulator.types.js";

/**
 * Plays 1,000 complete innings (500 two-innings matches, the second innings
 * chasing the first's score) from one seeded random function: every
 * generated delivery goes through the real scoring engine, and the engine's
 * output is checked against independently computed expectations.
 */

const SEED = 20_260_425;
const MATCHES = 500;
const config: InningsConfig = { maxLegalBalls: 120, maxWickets: 10 };
/**
 * Loop guard, so a generator bug fails the test instead of hanging it. An
 * innings has at most 120 legal balls; 1,000 deliveries would need ~880
 * wides or no-balls, which the default weights (~4.7%) never produce.
 */
const MAX_DELIVERIES_PER_INNINGS = 1_000;

type EndReason = "allOut" | "ballsBowled" | "targetReached";

interface InningsResult {
  final: InningsState;
  initial: InningsState;
  inputs: DeliveryInput[];
  rejections: string[];
  violations: string[];
  hitGuard: boolean;
}

function openingState(matchId: string, innings: number, roster: InningsRoster, target: number | null): InningsState {
  return {
    matchId,
    loopNo: 1,
    innings,
    runs: 0,
    wickets: 0,
    legalBalls: 0,
    strikerId: roster.battingOrder[0]!,
    nonStrikerId: roster.battingOrder[1]!,
    currentBowlerId: null,
    previousBowlerId: null,
    lastSeq: 0,
    dismissedBatterIds: [],
    isCompleted: false,
    target,
  };
}

/** Everything that must hold for one applied delivery; returns violations. */
function checkStep(prev: InningsState, input: DeliveryInput, next: InningsState, roster: InningsRoster): string[] {
  const problems: string[] = [];
  const fail = (message: string): void => {
    problems.push(`${input.matchId}/${input.innings} seq ${input.seq}: ${message}`);
  };
  const legal = isLegalDelivery(input);
  const wicket = input.wicketType !== null;

  // Sequence and over numbering.
  if (input.seq !== prev.lastSeq + 1 || next.lastSeq !== input.seq) fail("sequence is not consecutive");
  if (input.over !== Math.floor(prev.legalBalls / BALLS_PER_OVER)) fail("wrong zero-based over");

  // Score, wickets and legal balls.
  if (next.runs !== prev.runs + teamRunsAdded(input)) fail("runs do not add up");
  if (next.wickets !== prev.wickets + (wicket ? 1 : 0)) fail("wickets do not add up");
  if (next.legalBalls !== prev.legalBalls + (legal ? 1 : 0)) fail("legal balls do not add up");
  if (next.wickets > config.maxWickets || next.legalBalls > config.maxLegalBalls) fail("limit exceeded");
  if (input.runsBat === 4 || input.runsBat === 6) {
    if (input.wicketType === "runOut") fail("run-out after a boundary");
  }

  // Batters.
  const order = roster.battingOrder;
  if (input.strikerId !== prev.strikerId || input.nonStrikerId !== prev.nonStrikerId) fail("wrong batters on delivery");
  if (next.strikerId === next.nonStrikerId) fail("same batter at both ends");
  if (!order.includes(next.strikerId) || !order.includes(next.nonStrikerId)) fail("batter outside the batting side");
  if (wicket !== (input.playerOutId !== null)) fail("playerOutId does not match wicketType");
  if (input.nextBatterId !== null) {
    if (!wicket || next.isCompleted) fail("incoming batter without a continuing wicket");
    if (!order.includes(input.nextBatterId)) fail("incoming batter outside the batting side");
    if (prev.dismissedBatterIds.includes(input.nextBatterId)) fail("dismissed batter returned");
    if (input.nextBatterId === prev.strikerId || input.nextBatterId === prev.nonStrikerId) fail("incoming batter already in");
  } else if (wicket && !next.isCompleted) {
    fail("wicket without an incoming batter");
  }
  if (new Set(next.dismissedBatterIds).size !== next.dismissedBatterIds.length) fail("batter dismissed twice");
  if (!next.isCompleted) {
    if (next.dismissedBatterIds.includes(next.strikerId) || next.dismissedBatterIds.includes(next.nonStrikerId)) {
      fail("dismissed batter at the crease");
    }
  }

  // Bowlers.
  if (!roster.bowlers.includes(input.bowlerId)) fail("bowler outside the bowling side");
  if (prev.currentBowlerId !== null && input.bowlerId !== prev.currentBowlerId) fail("bowler changed mid-over");
  if (prev.currentBowlerId === null && input.bowlerId === prev.previousBowlerId) fail("consecutive overs");
  return problems;
}

function playInnings(initial: InningsState, roster: InningsRoster, random: RandomFn): InningsResult {
  const inputs: DeliveryInput[] = [];
  const rejections: string[] = [];
  const violations: string[] = [];
  let state = initial;
  while (!state.isCompleted && inputs.length < MAX_DELIVERIES_PER_INNINGS) {
    const input = generateDelivery(state, { config, roster, random });
    inputs.push(input);
    let next: InningsState;
    try {
      next = applyDelivery(state, input, config).state;
    } catch (error) {
      rejections.push(`${input.matchId}/${input.innings} seq ${input.seq}: ${String(error)}`);
      break;
    }
    violations.push(...checkStep(state, input, next, roster));
    state = next;
  }
  return { final: state, initial, inputs, rejections, violations, hitGuard: !state.isCompleted };
}

function endReason(state: InningsState): EndReason {
  if (state.target !== null && state.runs >= state.target) return "targetReached";
  if (state.wickets >= config.maxWickets) return "allOut";
  return "ballsBowled";
}

/** Plays every match; returns all innings results in order. */
function simulate(matches: number, seed: number): InningsResult[] {
  const random = createSeededRandom(seed);
  const results: InningsResult[] = [];
  for (let m = 0; m < matches; m += 1) {
    const matchId = `sim-${m}`;
    const first = playInnings(openingState(matchId, 1, createDemoRoster(1), null), createDemoRoster(1), random);
    const target = first.final.runs + 1;
    const second = playInnings(openingState(matchId, 2, createDemoRoster(2), target), createDemoRoster(2), random);
    results.push(first, second);
  }
  return results;
}

describe("delivery generator: 1,000-innings simulation", () => {
  let results: InningsResult[] = [];
  beforeAll(() => {
    results = simulate(MATCHES, SEED);
  });

  it("plays 1,000 innings to completion with zero rejected deliveries", () => {
    expect(results).toHaveLength(1_000);
    expect(results.flatMap((r) => r.rejections)).toEqual([]);
    expect(results.filter((r) => r.hitGuard)).toHaveLength(0);
    expect(results.every((r) => r.final.isCompleted)).toBe(true);
  });

  it("keeps sequence numbers, scores, wickets, legal balls and batters valid on every delivery", () => {
    expect(results.flatMap((r) => r.violations)).toEqual([]);
  });

  it("ends every innings for a valid reason, and reaches each reason", () => {
    const reasons = new Map<EndReason, number>();
    for (const { final } of results) {
      const reason = endReason(final);
      reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
      if (reason === "ballsBowled") expect(final.legalBalls).toBe(config.maxLegalBalls);
      expect(final.dismissedBatterIds).toHaveLength(final.wickets);
    }
    expect(reasons.get("allOut")).toBeGreaterThan(0);
    expect(reasons.get("ballsBowled")).toBeGreaterThan(0);
    expect(reasons.get("targetReached")).toBeGreaterThan(0);
  });

  it("produces plausible T20 totals", () => {
    const totals = results.filter((r) => r.final.innings === 1).map((r) => r.final.runs);
    const mean = totals.reduce((s, r) => s + r, 0) / totals.length;
    expect(mean).toBeGreaterThan(120);
    expect(mean).toBeLessThan(200);
  });

  it("is reproduced exactly by replaying the stored inputs", () => {
    for (const { initial, inputs, final } of results) {
      const stored = JSON.parse(JSON.stringify(inputs)) as DeliveryInput[];
      expect(replayDeliveries(initial, stored, config).state).toEqual(final);
    }
  });

  it("is deterministic for the seed", () => {
    const again = simulate(25, SEED);
    expect(again.map((r) => r.inputs)).toEqual(results.slice(0, 50).map((r) => r.inputs));
  });
});
