import { describe, expect, it } from "vitest";
import { validateInningsState } from "../../src/modules/scoring/scoring.engine.js";
import { ScoringError } from "../../src/modules/scoring/scoring.errors.js";
import type { InningsConfig, InningsState } from "../../src/modules/scoring/scoring.types.js";
import { createDemoRoster, DEMO_INNINGS_CONFIG, demoPlayerId } from "../../src/modules/simulator/simulator.config.js";
import { SimulatorStateError, type SimulatorStateErrorCode } from "../../src/modules/simulator/simulator.errors.js";
import { generateDelivery } from "../../src/modules/simulator/simulator.generator.js";
import {
  INT4_MAX,
  nextInningsState,
  openingInningsState,
  type OpeningInningsParams,
  secondInningsTarget,
} from "../../src/modules/simulator/simulator.innings.js";
import { createSeededRandom } from "../../src/modules/simulator/simulator.random.js";
import { deepFreeze, simulateMatch } from "../support/simulated-match.js";

const config = DEMO_INNINGS_CONFIG;
const t1 = (slot: number): string => demoPlayerId(1, slot);
const t2 = (slot: number): string => demoPlayerId(2, slot);

/** A completed first innings: all out for `runs` (dismissed: slots 2..11). */
function allOutFirstInnings(overrides: Partial<InningsState> = {}): InningsState {
  return {
    matchId: "m1",
    loopNo: 1,
    innings: 1,
    runs: 143,
    wickets: 10,
    legalBalls: 100,
    strikerId: t1(1),
    nonStrikerId: t1(11),
    currentBowlerId: t2(8),
    previousBowlerId: t2(7),
    lastSeq: 106,
    dismissedBatterIds: Array.from({ length: 10 }, (_, i) => t1(i + 2)),
    isCompleted: true,
    target: null,
    ...overrides,
  };
}

/** A completed second innings in which all 120 balls were bowled. */
function oversUpSecondInnings(overrides: Partial<InningsState> = {}): InningsState {
  return {
    matchId: "m1",
    loopNo: 1,
    innings: 2,
    runs: 150,
    wickets: 4,
    legalBalls: 120,
    strikerId: t2(5),
    nonStrikerId: t2(6),
    currentBowlerId: null,
    previousBowlerId: t1(9),
    lastSeq: 240,
    dismissedBatterIds: [t2(1), t2(2), t2(3), t2(4)],
    isCompleted: true,
    target: 160,
    ...overrides,
  };
}

function expectStateError(run: () => unknown, code: SimulatorStateErrorCode): SimulatorStateError {
  let caught: unknown;
  try {
    run();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(SimulatorStateError);
  expect((caught as SimulatorStateError).code).toBe(code);
  return caught as SimulatorStateError;
}

describe("DEMO_INNINGS_CONFIG", () => {
  it("is a frozen T20 config the demo roster supports", () => {
    expect(DEMO_INNINGS_CONFIG).toEqual({ maxLegalBalls: 120, maxWickets: 10 });
    expect(Object.isFrozen(DEMO_INNINGS_CONFIG)).toBe(true);
    expect(createDemoRoster(1).battingOrder.length).toBeGreaterThanOrEqual(DEMO_INNINGS_CONFIG.maxWickets + 1);
  });
});

describe("openingInningsState", () => {
  it("opens the first innings with team 1's openers, no bowler and no target", () => {
    expect(openingInningsState({ matchId: "m1", loopNo: 4, innings: 1, lastSeq: 977, target: null })).toEqual({
      matchId: "m1",
      loopNo: 4,
      innings: 1,
      runs: 0,
      wickets: 0,
      legalBalls: 0,
      strikerId: "team1-p01",
      nonStrikerId: "team1-p02",
      currentBowlerId: null,
      previousBowlerId: null,
      lastSeq: 977,
      dismissedBatterIds: [],
      isCompleted: false,
      target: null,
    });
  });

  it("opens the second innings with team 2's openers and the target", () => {
    expect(openingInningsState({ matchId: "m1", loopNo: 1, innings: 2, lastSeq: 130, target: 171 })).toMatchObject({
      innings: 2,
      strikerId: "team2-p01",
      nonStrikerId: "team2-p02",
      target: 171,
      lastSeq: 130,
    });
  });

  it.each([1, 2] as const)("gives a state the engine and the generator accept (innings %i)", (innings) => {
    const state = openingInningsState({ matchId: "m1", loopNo: 1, innings, lastSeq: 0, target: innings === 2 ? 1 : null });
    expect(() => validateInningsState(state, config)).not.toThrow();
    const input = generateDelivery(state, { config, roster: createDemoRoster(innings), random: createSeededRandom(1) });
    expect(createDemoRoster(innings).bowlers).toContain(input.bowlerId);
  });

  it.each<[string, Partial<OpeningInningsParams>]>([
    ["an empty matchId", { matchId: "" }],
    ["loop 0", { loopNo: 0 }],
    ["a fractional loop", { loopNo: 1.5 }],
    ["innings 0", { innings: 0 }],
    ["innings 3", { innings: 3 }],
    ["a negative lastSeq", { lastSeq: -1 }],
    ["a lastSeq with no room for the next seq", { lastSeq: INT4_MAX }],
    ["a first innings with a target", { innings: 1, target: 100 }],
    ["a second innings without a target", { innings: 2, target: null }],
    ["a second innings with target 0", { innings: 2, target: 0 }],
    ["a second innings with a target above INT4", { innings: 2, target: INT4_MAX + 1 }],
  ])("rejects %s", (_label, overrides) => {
    const params: OpeningInningsParams = { matchId: "m1", loopNo: 1, innings: 1, lastSeq: 0, target: null, ...overrides };
    expectStateError(() => openingInningsState(params), "INVALID_OPENING_STATE");
  });
});

describe("nextInningsState: valid transitions", () => {
  it("moves the first innings to the second of the same loop with target = runs + 1", () => {
    const next = nextInningsState(allOutFirstInnings({ loopNo: 5, lastSeq: 1210 }), config);
    expect(next).toEqual(openingInningsState({ matchId: "m1", loopNo: 5, innings: 2, lastSeq: 1210, target: 144 }));
  });

  it("gives target 1 after a first innings of 0", () => {
    expect(nextInningsState(allOutFirstInnings({ runs: 0 }), config).target).toBe(1);
  });

  it.each<[string, InningsState]>([
    ["all balls bowled", oversUpSecondInnings()],
    ["target reached", oversUpSecondInnings({ runs: 163, legalBalls: 98, lastSeq: 230, currentBowlerId: t1(10) })],
    ["all out", oversUpSecondInnings({ wickets: 10, legalBalls: 77, lastSeq: 220, currentBowlerId: t1(10), dismissedBatterIds: Array.from({ length: 10 }, (_, i) => t2(i + 1)), strikerId: t2(11), nonStrikerId: t2(10) })],
    ["a tie", oversUpSecondInnings({ runs: 159 })],
  ])("moves the second innings to loop + 1, innings 1 (%s)", (_label, completed) => {
    expect(nextInningsState(completed, config)).toEqual(
      openingInningsState({ matchId: "m1", loopNo: 2, innings: 1, lastSeq: completed.lastSeq, target: null }),
    );
  });

  it("does not carry dismissed batters, crease or bowlers into the next innings", () => {
    const next = nextInningsState(allOutFirstInnings(), config);
    expect(next).toMatchObject({ runs: 0, wickets: 0, legalBalls: 0, dismissedBatterIds: [], currentBowlerId: null, previousBowlerId: null });
    expect([next.strikerId, next.nonStrikerId]).toEqual([t2(1), t2(2)]);
  });

  it("accepts a completed innings whose last dismissed batter is still at the crease", () => {
    expect(() => nextInningsState(allOutFirstInnings({ strikerId: t1(2) }), config)).not.toThrow();
  });

  it("works on innings completed by the real engine, and does not mutate them", () => {
    const match = simulateMatch({ seed: 5, innings: 2 });
    expect(match.current).toMatchObject({ loopNo: 2, innings: 1, target: null });
    const firstEnd = match.deliveries[match.inningsEnds[0]!]!;
    expect(match.before[match.inningsEnds[0]! + 1]).toMatchObject({ innings: 2, target: secondInningsTarget(firstEnd) });

    const frozen = deepFreeze(allOutFirstInnings());
    expect(() => nextInningsState(frozen, deepFreeze({ ...config }))).not.toThrow();
  });

  it("keeps seq continuous and the loop/innings pattern over three loops", () => {
    const match = simulateMatch({ seed: 11, innings: 6 });
    expect(match.deliveries.map((d) => d.seq)).toEqual(match.deliveries.map((_, i) => i + 1));
    const order = match.deliveries
      .map((d) => `${d.loopNo}.${d.innings}`)
      .filter((key, i, all) => key !== all[i - 1]);
    expect(order).toEqual(["1.1", "1.2", "2.1", "2.2", "3.1", "3.2"]);
    expect(match.current).toMatchObject({ loopNo: 4, innings: 1, lastSeq: match.deliveries.length });
  });

  it("secondInningsTarget reads a state or a delivery", () => {
    expect(secondInningsTarget(allOutFirstInnings())).toBe(144);
    expect(secondInningsTarget({ runsAfter: 99 } as never)).toBe(100);
  });
});

describe("nextInningsState: rejected transitions", () => {
  it("rejects an open innings", () => {
    expectStateError(() => nextInningsState({ ...allOutFirstInnings(), isCompleted: false, wickets: 3, dismissedBatterIds: [t1(3), t1(4), t1(5)] }, config), "INVALID_TRANSITION");
  });

  it.each<[string, InningsState, InningsConfig?]>([
    ["no end condition met", allOutFirstInnings({ wickets: 3, dismissedBatterIds: [t1(3), t1(4), t1(5)] })],
    ["a duplicate dismissed batter", allOutFirstInnings({ dismissedBatterIds: [...Array.from({ length: 9 }, (_, i) => t1(i + 2)), t1(2)] })],
    ["the same batter at both ends", allOutFirstInnings({ nonStrikerId: t1(1) })],
    ["a bowler equal to the previous one", allOutFirstInnings({ currentBowlerId: t2(7) })],
    ["more wickets than the config allows", allOutFirstInnings(), { maxLegalBalls: 120, maxWickets: 9 }],
    ["an invalid config", allOutFirstInnings(), { maxLegalBalls: 0, maxWickets: 10 }],
  ])("rejects a state the scoring engine rejects (%s), keeping its error as cause", (_label, state, cfg = config) => {
    const error = expectStateError(() => nextInningsState(state, cfg), "INVALID_TRANSITION");
    expect(error.cause).toBeInstanceOf(ScoringError);
  });

  it.each<[string, InningsState]>([
    ["loop 0", allOutFirstInnings({ loopNo: 0 })],
    ["innings 3", allOutFirstInnings({ innings: 3 })],
    ["innings 0", allOutFirstInnings({ innings: 0 })],
    ["a first innings with a target", allOutFirstInnings({ target: 500 })],
    ["a second innings without a target", oversUpSecondInnings({ target: null })],
    // Engine-valid (no legal balls, a wide opened the over) but 10 wickets need 10 seqs.
    ["lastSeq below the wickets taken", allOutFirstInnings({ legalBalls: 0, lastSeq: 9, previousBowlerId: null })],
    ["a lastSeq with no room for the next seq", allOutFirstInnings({ lastSeq: INT4_MAX })],
    ["a loop number at the database limit", oversUpSecondInnings({ loopNo: INT4_MAX })],
    ["a batter outside the batting side", allOutFirstInnings({ nonStrikerId: t2(1) })],
    ["a dismissed batter outside the batting side", allOutFirstInnings({ dismissedBatterIds: [...Array.from({ length: 9 }, (_, i) => t1(i + 2)), "stranger"] })],
    ["a bowler outside the bowling side", allOutFirstInnings({ currentBowlerId: t1(7) })],
  ])("rejects a simulator rule violation: %s", (_label, state) => {
    expectStateError(() => nextInningsState(state, config), "INVALID_TRANSITION");
  });
});
