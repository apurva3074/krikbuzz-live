import { describe, expect, it } from "vitest";
import { applyDelivery, isLegalDelivery, teamRunsAdded } from "../../src/modules/scoring/scoring.engine.js";
import type { DeliveryInput, InningsConfig, InningsState } from "../../src/modules/scoring/scoring.types.js";
import { createDemoRoster, DEFAULT_OUTCOME_WEIGHTS, demoPlayerId } from "../../src/modules/simulator/simulator.config.js";
import { DeliveryGeneratorError, type DeliveryGeneratorErrorCode } from "../../src/modules/simulator/simulator.errors.js";
import { generateDelivery } from "../../src/modules/simulator/simulator.generator.js";
import { createSeededRandom } from "../../src/modules/simulator/simulator.random.js";
import type {
  DeliveryGeneratorOptions,
  InningsRoster,
  OutcomeWeights,
  RandomFn,
} from "../../src/modules/simulator/simulator.types.js";

const config: InningsConfig = { maxLegalBalls: 120, maxWickets: 10 };
const roster = createDemoRoster(1);
const bat = (slot: number): string => demoPlayerId(1, slot);
const bowl = (slot: number): string => demoPlayerId(2, slot);

/** A valid open innings state; dismissed batters default to slots 3, 4, ... */
function makeState(overrides: Partial<InningsState> = {}): InningsState {
  const wickets = overrides.wickets ?? 0;
  return {
    matchId: "m1",
    loopNo: 1,
    innings: 1,
    runs: 0,
    wickets: 0,
    legalBalls: 0,
    strikerId: bat(1),
    nonStrikerId: bat(2),
    currentBowlerId: null,
    previousBowlerId: null,
    lastSeq: 0,
    dismissedBatterIds: Array.from({ length: wickets }, (_, i) => bat(i + 3)),
    isCompleted: false,
    target: null,
    ...overrides,
  };
}

/** Mid-over: bowler slot 7 has bowled `ball` legal balls of over `over`. */
function midOver(over: number, ball: number, overrides: Partial<InningsState> = {}): InningsState {
  return makeState({
    legalBalls: over * 6 + ball,
    lastSeq: over * 6 + ball,
    currentBowlerId: bowl(7),
    previousBowlerId: over > 0 ? bowl(8) : null,
    ...overrides,
  });
}

function options(random: RandomFn, overrides: Partial<DeliveryGeneratorOptions> = {}): DeliveryGeneratorOptions {
  return { config, roster, random, ...overrides };
}

/** Weights that allow only the given outcomes. */
function only(...outcomes: (keyof OutcomeWeights)[]): OutcomeWeights {
  const weights = Object.fromEntries(Object.keys(DEFAULT_OUTCOME_WEIGHTS).map((k) => [k, 0]));
  for (const outcome of outcomes) weights[outcome] = 1;
  return weights as unknown as OutcomeWeights;
}

/** Generates `count` deliveries for `state` with seeds 1..count, each applied to check validity. */
function sample(state: InningsState, count: number, overrides: Partial<DeliveryGeneratorOptions> = {}): DeliveryInput[] {
  return Array.from({ length: count }, (_, i) => {
    const input = generateDelivery(state, options(createSeededRandom(i + 1), overrides));
    applyDelivery(state, input, overrides.config ?? config); // throws if rejected
    return input;
  });
}

function expectGeneratorError(run: () => unknown, code: DeliveryGeneratorErrorCode): void {
  let caught: unknown;
  try {
    run();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(DeliveryGeneratorError);
  expect((caught as DeliveryGeneratorError).code).toBe(code);
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const key of Object.keys(value)) deepFreeze((value as Record<string, unknown>)[key]);
    Object.freeze(value);
  }
  return value;
}

/** A label for each delivery category, used to check coverage. */
function category(d: DeliveryInput): string {
  const wicket = d.wicketType === null ? "" : `:${d.wicketType}${d.playerOutId === d.nonStrikerId ? "(nonStriker)" : ""}`;
  if (d.widePenalty === 1) return `wide+${d.wideCompletedRuns}${wicket}`;
  if (d.noBallPenalty === 1) {
    if (d.byeRuns > 0) return `noBall+bye${wicket}`;
    if (d.legByeRuns > 0) return `noBall+legBye${wicket}`;
    return `noBall+bat${d.runsBat === 0 ? 0 : "Runs"}${wicket}`;
  }
  if (d.byeRuns > 0) return `bye${wicket}`;
  if (d.legByeRuns > 0) return `legBye${wicket}`;
  return wicket === "" ? `bat${d.runsBat}` : `legal${wicket}`;
}

describe("createSeededRandom", () => {
  it("is deterministic per seed and returns numbers in [0, 1)", () => {
    const a = createSeededRandom(42);
    const b = createSeededRandom(42);
    const values = Array.from({ length: 10_000 }, () => a());
    expect(Array.from({ length: 10_000 }, () => b())).toEqual(values);
    expect(values.every((v) => v >= 0 && v < 1)).toBe(true);
    // Roughly uniform: the mean of 10k draws is close to 0.5.
    expect(Math.abs(values.reduce((s, v) => s + v, 0) / values.length - 0.5)).toBeLessThan(0.02);
  });

  it("gives different sequences for different seeds", () => {
    const a = createSeededRandom(1);
    const b = createSeededRandom(2);
    expect([a(), a(), a()]).not.toEqual([b(), b(), b()]);
  });

  it("rejects a non-integer seed", () => {
    expect(() => createSeededRandom(1.5)).toThrow(TypeError);
    expect(() => createSeededRandom(Number.NaN)).toThrow(TypeError);
  });
});

describe("createDemoRoster", () => {
  it("gives deterministic ids: team 1 bats in odd innings, team 2 in even ones", () => {
    expect(createDemoRoster(1)).toEqual({
      battingOrder: Array.from({ length: 11 }, (_, i) => demoPlayerId(1, i + 1)),
      bowlers: [7, 8, 9, 10, 11].map((s) => demoPlayerId(2, s)),
    });
    expect(createDemoRoster(2).battingOrder[0]).toBe("team2-p01");
    expect(createDemoRoster(2).bowlers[0]).toBe("team1-p07");
  });
});

describe("generateDelivery: delivery categories", () => {
  // Each category is forced through the weights and every delivery is
  // applied to the engine by `sample`, which throws on a rejection.
  const state = midOver(3, 2, { runs: 30, wickets: 1 });

  it.each<[keyof OutcomeWeights, (d: DeliveryInput) => boolean]>([
    ["dot", (d) => isLegalDelivery(d) && teamRunsAdded(d) === 0 && d.wicketType === null],
    ["single", (d) => isLegalDelivery(d) && d.runsBat === 1 && teamRunsAdded(d) === 1],
    ["double", (d) => isLegalDelivery(d) && d.runsBat === 2 && teamRunsAdded(d) === 2],
    ["triple", (d) => isLegalDelivery(d) && d.runsBat === 3 && teamRunsAdded(d) === 3],
    ["four", (d) => isLegalDelivery(d) && d.runsBat === 4 && teamRunsAdded(d) === 4],
    ["six", (d) => isLegalDelivery(d) && d.runsBat === 6 && teamRunsAdded(d) === 6],
    ["bye", (d) => isLegalDelivery(d) && d.byeRuns > 0 && teamRunsAdded(d) === d.byeRuns],
    ["legBye", (d) => isLegalDelivery(d) && d.legByeRuns > 0 && teamRunsAdded(d) === d.legByeRuns],
    ["wide", (d) => d.widePenalty === 1 && d.noBallPenalty === 0],
    ["noBall", (d) => d.noBallPenalty === 1 && d.widePenalty === 0],
    ["wicket", (d) => isLegalDelivery(d) && d.wicketType !== null],
  ])("generates only %s deliveries when forced", (outcome, matches) => {
    const deliveries = sample(state, 300, { weights: only(outcome) });
    expect(deliveries.every(matches)).toBe(true);
  });

  it("covers every delivery category and dismissal type under the default weights", () => {
    const seen = new Set<string>();
    const random = createSeededRandom(2026);
    for (let i = 0; i < 200; i += 1) {
      let state = makeState({ matchId: `cov-${i}` });
      while (!state.isCompleted) {
        const input = generateDelivery(state, options(random));
        seen.add(category(input));
        state = applyDelivery(state, input, config).state;
      }
    }
    expect([...seen]).toEqual(
      expect.arrayContaining([
        "bat0", "bat1", "bat2", "bat3", "bat4", "bat6",
        "bye", "legBye",
        "wide+0", "wide+1", "wide+2", "wide+4",
        "noBall+bat0", "noBall+batRuns", "noBall+bye", "noBall+legBye",
        "legal:bowled", "legal:caught", "legal:lbw", "legal:stumped", "legal:hitWicket",
        "legal:runOut", "legal:runOut(nonStriker)",
        "wide+0:stumped",
      ]),
    );
    expect([...seen].some((c) => c.startsWith("wide+") && c.includes(":runOut"))).toBe(true);
    expect([...seen].some((c) => c.startsWith("noBall+") && c.includes(":runOut"))).toBe(true);
  });

  it("generates the dismissal-specific run rules the engine requires", () => {
    const deliveries = sample(state, 500, { weights: only("wicket", "wide", "noBall") });
    for (const d of deliveries.filter((x) => x.wicketType !== null)) {
      if (d.wicketType === "runOut") {
        expect([4, 6]).not.toContain(d.runsBat);
      } else {
        expect(d.playerOutId).toBe(d.strikerId);
        expect(d.runsBat + d.byeRuns + d.legByeRuns + d.wideCompletedRuns).toBe(0);
      }
      if (d.noBallPenalty === 1) expect(d.wicketType).toBe("runOut");
      if (d.widePenalty === 1) expect(["stumped", "runOut"]).toContain(d.wicketType);
    }
  });
});

describe("generateDelivery: position fields", () => {
  it("copies the context, next seq, zero-based over and current batters", () => {
    const state = midOver(7, 4, { matchId: "m9", loopNo: 3, innings: 1, lastSeq: 49 });
    const d = generateDelivery(state, options(createSeededRandom(5)));
    expect(d).toMatchObject({
      matchId: "m9",
      loopNo: 3,
      innings: 1,
      seq: 50,
      over: 7,
      strikerId: bat(1),
      nonStrikerId: bat(2),
    });
  });

  it("uses the next over number on the first ball after an over ends", () => {
    const state = makeState({ legalBalls: 18, lastSeq: 19, previousBowlerId: bowl(7) });
    expect(generateDelivery(state, options(createSeededRandom(1))).over).toBe(3);
  });
});

describe("generateDelivery: bowlers", () => {
  it("keeps the current bowler mid-over", () => {
    expect(sample(midOver(2, 3), 50).every((d) => d.bowlerId === bowl(7))).toBe(true);
  });

  it("keeps the bowler who opened an over with a wide or no-ball", () => {
    const state = makeState({ legalBalls: 6, lastSeq: 7, currentBowlerId: bowl(9), previousBowlerId: bowl(7) });
    expect(sample(state, 50).every((d) => d.bowlerId === bowl(9))).toBe(true);
  });

  it("never gives consecutive overs to the same bowler, and uses every other bowler", () => {
    const state = makeState({ legalBalls: 12, lastSeq: 13, previousBowlerId: bowl(8) });
    const bowlers = new Set(sample(state, 300).map((d) => d.bowlerId));
    expect(bowlers).toEqual(new Set([bowl(7), bowl(9), bowl(10), bowl(11)]));
  });

  it("lets anyone in the roster bowl the first over", () => {
    expect(new Set(sample(makeState(), 300).map((d) => d.bowlerId))).toEqual(new Set(roster.bowlers));
  });

  it("alternates with a two-bowler roster", () => {
    const twoBowlers: InningsRoster = { ...roster, bowlers: [bowl(7), bowl(8)] };
    const state = makeState({ legalBalls: 6, lastSeq: 6, previousBowlerId: bowl(7) });
    expect(sample(state, 30, { roster: twoBowlers }).every((d) => d.bowlerId === bowl(8))).toBe(true);
  });
});

describe("generateDelivery: incoming batters", () => {
  const forceWickets = { weights: only("wicket", "wide", "noBall") };

  it("chooses the first batter neither dismissed nor at the crease", () => {
    // Dismissed: slots 1 and 3; at the crease: slots 2 and 4.
    const state = makeState({ wickets: 2, dismissedBatterIds: [bat(1), bat(3)], strikerId: bat(4), nonStrikerId: bat(2), lastSeq: 2 });
    const wickets = sample(state, 300, forceWickets).filter((d) => d.wicketType !== null);
    expect(wickets.length).toBeGreaterThan(0);
    expect(wickets.every((d) => d.nextBatterId === bat(5))).toBe(true);
  });

  it("sets nextBatterId only on a wicket", () => {
    const deliveries = sample(midOver(4, 1), 300, forceWickets);
    for (const d of deliveries) expect(d.nextBatterId === null).toBe(d.wicketType === null);
  });

  it("never picks a dismissed batter as late as the last pair", () => {
    // Eight down: slots 3-10 dismissed, slots 1 and 2 at the crease.
    const state = midOver(10, 1, { wickets: 8 });
    const wickets = sample(state, 300, forceWickets).filter((d) => d.wicketType !== null);
    expect(wickets.every((d) => d.nextBatterId === bat(11))).toBe(true);
  });

  it("gives no incoming batter for the last wicket (all out)", () => {
    const state = midOver(10, 1, { wickets: 9 });
    const wickets = sample(state, 300, forceWickets).filter((d) => d.wicketType !== null);
    expect(wickets.length).toBeGreaterThan(0);
    for (const d of wickets) {
      expect(d.nextBatterId).toBeNull();
      expect(applyDelivery(state, d, config).state).toMatchObject({ isCompleted: true, wickets: 10 });
    }
  });

  it("gives no incoming batter for a wicket on the final legal ball, but one for a wicket off a wide then", () => {
    const state = midOver(19, 5);
    const wickets = sample(state, 400, forceWickets).filter((d) => d.wicketType !== null);
    expect(wickets.some((d) => isLegalDelivery(d))).toBe(true);
    expect(wickets.some((d) => !isLegalDelivery(d))).toBe(true);
    for (const d of wickets) {
      expect(d.nextBatterId).toBe(isLegalDelivery(d) ? null : bat(3));
    }
  });

  it("gives no incoming batter when a run-out ball reaches the target", () => {
    const state = midOver(12, 2, { innings: 2, runs: 149, target: 150 });
    const wickets = sample(state, 500, forceWickets).filter((d) => d.wicketType !== null);
    const winning = wickets.filter((d) => teamRunsAdded(d) > 0);
    const losing = wickets.filter((d) => teamRunsAdded(d) === 0);
    expect(winning.length).toBeGreaterThan(0);
    expect(losing.length).toBeGreaterThan(0);
    for (const d of winning) expect(d.nextBatterId).toBeNull();
    for (const d of losing) expect(d.nextBatterId).toBe(bat(3));
  });
});

describe("generateDelivery: run-out off a no-ball", () => {
  /**
   * Replays a fixed list of draws; fails if the generator asks for more.
   * With only no-balls allowed and the bowler already assigned, the draws
   * are: outcome, no-ball kind (0.995 selects the run-out, the last 1% of
   * that table), runs completed (<0.5: 0, <0.9: 1, else 2), and the batter
   * out (<0.5: striker, else non-striker).
   */
  function scripted(values: number[]): RandomFn {
    let i = 0;
    return () => {
      if (i >= values.length) throw new Error("scripted random exhausted");
      return values[i++]!;
    };
  }

  it.each<[string, number, number, number, "striker" | "nonStriker"]>([
    ["striker out after no runs", 0.1, 0.1, 0, "striker"],
    ["non-striker out after one run", 0.6, 0.9, 1, "nonStriker"],
    ["striker out after two runs", 0.95, 0.2, 2, "striker"],
  ])("generates and applies a no-ball run-out: %s", (_label, runsDraw, endDraw, expectedRuns, end) => {
    const state = midOver(3, 2, { runs: 30, wickets: 1, lastSeq: 25 });
    const input = generateDelivery(state, options(scripted([0.5, 0.995, runsDraw, endDraw]), { weights: only("noBall") }));

    expect(input.noBallPenalty).toBe(1);
    expect(input.widePenalty).toBe(0);
    expect(input.wicketType).toBe("runOut");
    expect([state.strikerId, state.nonStrikerId]).toContain(input.playerOutId);
    expect(input.playerOutId).toBe(end === "striker" ? state.strikerId : state.nonStrikerId);
    expect(input.runsBat).toBeGreaterThanOrEqual(0);
    expect(input.runsBat).toBeLessThanOrEqual(2);
    expect(input.runsBat).toBe(expectedRuns);
    expect(input).toMatchObject({ byeRuns: 0, legByeRuns: 0, wideCompletedRuns: 0, nextBatterId: bat(4) });

    const { state: next } = applyDelivery(state, input, config);
    expect(next.wickets).toBe(state.wickets + 1);
    expect(next.runs).toBe(state.runs + 1 + expectedRuns);
    expect(next.legalBalls).toBe(state.legalBalls);
    expect(next.lastSeq).toBe(input.seq);
    expect(next.dismissedBatterIds).toEqual([...state.dismissedBatterIds, input.playerOutId]);
    expect([next.strikerId, next.nonStrikerId]).toContain(bat(4));
    expect([next.strikerId, next.nonStrikerId]).not.toContain(input.playerOutId);
  });
});

describe("generateDelivery: determinism and purity", () => {
  it("produces the same deliveries for the same seed", () => {
    const run = (seed: number): DeliveryInput[] => {
      const random = createSeededRandom(seed);
      let state = makeState();
      const inputs: DeliveryInput[] = [];
      while (!state.isCompleted) {
        const input = generateDelivery(state, options(random));
        inputs.push(input);
        state = applyDelivery(state, input, config).state;
      }
      return inputs;
    };
    expect(run(7)).toEqual(run(7));
    expect(run(7)).not.toEqual(run(8));
  });

  it("does not mutate the state, roster, config or weights", () => {
    const state = deepFreeze(midOver(5, 5, { wickets: 3, runs: 41 }));
    const frozen = deepFreeze({
      config: { ...config },
      roster: { battingOrder: [...roster.battingOrder], bowlers: [...roster.bowlers] },
      weights: { ...DEFAULT_OUTCOME_WEIGHTS },
    });
    const copy = structuredClone(state);
    for (let seed = 1; seed <= 200; seed += 1) {
      generateDelivery(state, { ...frozen, random: createSeededRandom(seed) });
    }
    expect(state).toEqual(copy);
  });

  it("only ever calls the injected random function", () => {
    let calls = 0;
    const seeded = createSeededRandom(3);
    const counting: RandomFn = () => {
      calls += 1;
      return seeded();
    };
    generateDelivery(makeState(), options(counting));
    expect(calls).toBeGreaterThanOrEqual(2); // bowler + outcome
  });
});

describe("generateDelivery: rejected inputs", () => {
  const random = createSeededRandom(1);

  it("refuses to generate for a completed innings, without drawing randomness", () => {
    let calls = 0;
    const counting: RandomFn = () => {
      calls += 1;
      return 0.5;
    };
    const done = makeState({ legalBalls: 120, lastSeq: 120, previousBowlerId: bowl(7), isCompleted: true });
    expectGeneratorError(() => generateDelivery(done, options(counting)), "INNINGS_COMPLETED");
    expect(calls).toBe(0);
  });

  it.each([1, 1.5, -0.1, Number.NaN, Number.POSITIVE_INFINITY, "0.5" as never])(
    "rejects a random function returning %s",
    (value) => {
      expectGeneratorError(() => generateDelivery(makeState(), options(() => value)), "INVALID_RANDOM");
    },
  );

  it("accepts a random function at the bounds of [0, 1)", () => {
    for (const value of [0, 1 - Number.EPSILON]) {
      const input = generateDelivery(makeState(), options(() => value));
      expect(() => applyDelivery(makeState(), input, config)).not.toThrow();
    }
  });

  it.each<[string, InningsRoster]>([
    ["too few batters for maxWickets", { ...roster, battingOrder: roster.battingOrder.slice(0, 10) }],
    ["a single bowler", { ...roster, bowlers: [bowl(7)] }],
    ["a duplicate batter", { ...roster, battingOrder: [...roster.battingOrder, bat(1)] }],
    ["a bowler who also bats", { ...roster, bowlers: [bowl(7), bat(11)] }],
    ["an empty player id", { ...roster, bowlers: [bowl(7), ""] }],
    ["a non-array batting order", { ...roster, battingOrder: "team1" as never }],
  ])("rejects a roster with %s", (_label, badRoster) => {
    expectGeneratorError(() => generateDelivery(makeState(), options(random, { roster: badRoster })), "INVALID_ROSTER");
  });

  it.each<[string, Partial<InningsState>]>([
    ["a striker outside the batting order", { strikerId: "stranger" }],
    ["a non-striker outside the batting order", { nonStrikerId: "stranger" }],
    ["a striker from the bowling side", { strikerId: bowl(7) }],
    ["a current bowler outside the bowlers", { legalBalls: 2, lastSeq: 2, currentBowlerId: "stranger" }],
    ["a current bowler from the batting side", { legalBalls: 2, lastSeq: 2, currentBowlerId: bat(5) }],
    ["a previous bowler outside the bowlers", { legalBalls: 6, lastSeq: 6, previousBowlerId: "stranger" }],
  ])("rejects a state with %s", (_label, overrides) => {
    expectGeneratorError(() => generateDelivery(makeState(overrides), options(random)), "INVALID_ROSTER");
  });

  it("accepts states whose bowlers are not yet assigned", () => {
    // Before the first ball, and between overs.
    for (const state of [makeState(), makeState({ legalBalls: 6, lastSeq: 6, previousBowlerId: bowl(7) })]) {
      const input = generateDelivery(state, options(createSeededRandom(4)));
      expect(() => applyDelivery(state, input, config)).not.toThrow();
    }
  });

  it("accepts a smaller roster when maxWickets is smaller", () => {
    const small: InningsRoster = { battingOrder: [bat(1), bat(2), bat(3)], bowlers: [bowl(7), bowl(8)] };
    const smallConfig: InningsConfig = { maxLegalBalls: 12, maxWickets: 2 };
    expect(sample(makeState(), 20, { roster: small, config: smallConfig })).toHaveLength(20);
  });

  it.each<[string, OutcomeWeights]>([
    ["all zero", only()],
    ["negative", { ...DEFAULT_OUTCOME_WEIGHTS, dot: -1 }],
    ["NaN", { ...DEFAULT_OUTCOME_WEIGHTS, six: Number.NaN }],
    ["infinite", { ...DEFAULT_OUTCOME_WEIGHTS, four: Number.POSITIVE_INFINITY }],
    ["missing", { dot: 1 } as OutcomeWeights],
    ["finite but overflowing when summed", { ...only("dot", "single", "four"), dot: Number.MAX_VALUE, single: Number.MAX_VALUE, four: Number.MAX_VALUE }],
  ])("rejects weights that are %s", (_label, weights) => {
    expectGeneratorError(() => generateDelivery(makeState(), options(random, { weights })), "INVALID_WEIGHTS");
  });

  it.each<InningsConfig>([
    { maxLegalBalls: 0, maxWickets: 10 },
    { maxLegalBalls: 120, maxWickets: 1.5 },
  ])("rejects config %o", (badConfig) => {
    expectGeneratorError(() => generateDelivery(makeState(), options(random, { config: badConfig })), "INVALID_CONFIG");
  });
});
