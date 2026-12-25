import { describe, expect, it } from "vitest";
import {
  applyDelivery,
  bowlerRunsConceded,
  completedRunningRuns,
  deriveBowlerFigures,
  isBallFaced,
  isBowlerWicket,
  isLegalDelivery,
  replayDeliveries,
  teamRunsAdded,
} from "../../src/modules/scoring/scoring.engine.js";
import { ScoringError, type ScoringErrorCode } from "../../src/modules/scoring/scoring.errors.js";
import type {
  ApplyDeliveryResult,
  Delivery,
  DeliveryInput,
  InningsConfig,
  InningsState,
} from "../../src/modules/scoring/scoring.types.js";

// Batters A..F, bowlers X, Y, Z.
const config: InningsConfig = { maxLegalBalls: 120, maxWickets: 10 };

/**
 * A valid innings state. Unless given, `dismissedBatterIds` is filled with
 * placeholder ids (out1, out2, ...) to match `wickets`.
 */
function makeState(overrides: Partial<InningsState> = {}): InningsState {
  const wickets = overrides.wickets ?? 0;
  return {
    dismissedBatterIds: Array.from({ length: wickets }, (_, i) => `out${i + 1}`),
    matchId: "m1",
    loopNo: 1,
    innings: 1,
    runs: 0,
    wickets: 0,
    legalBalls: 0,
    strikerId: "A",
    nonStrikerId: "B",
    currentBowlerId: null,
    previousBowlerId: null,
    lastSeq: 0,
    isCompleted: false,
    target: null,
    ...overrides,
  };
}

/** A valid dot ball for `state`, with the given fields replaced. */
function makeInput(state: InningsState, overrides: Partial<DeliveryInput> = {}): DeliveryInput {
  return {
    matchId: state.matchId,
    seq: state.lastSeq + 1,
    loopNo: state.loopNo,
    innings: state.innings,
    over: Math.floor(state.legalBalls / 6),
    strikerId: state.strikerId,
    nonStrikerId: state.nonStrikerId,
    bowlerId: state.currentBowlerId ?? "X",
    runsBat: 0,
    widePenalty: 0,
    wideCompletedRuns: 0,
    noBallPenalty: 0,
    byeRuns: 0,
    legByeRuns: 0,
    wicketType: null,
    playerOutId: null,
    nextBatterId: null,
    ...overrides,
  };
}

function play(
  state: InningsState,
  overrides: Partial<DeliveryInput> = {},
  cfg: InningsConfig = config,
): ApplyDeliveryResult {
  return applyDelivery(state, makeInput(state, overrides), cfg);
}

function expectRejected(
  state: InningsState,
  overrides: Partial<DeliveryInput>,
  code: ScoringErrorCode,
  cfg: InningsConfig = config,
): void {
  const input = makeInput(state, overrides);
  let caught: unknown;
  try {
    applyDelivery(state, input, cfg);
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(ScoringError);
  expect((caught as ScoringError).code).toBe(code);
}

/** Mid-over state: bowler X has bowled `ball` legal balls of over `over`. */
function midOver(over: number, ball: number, overrides: Partial<InningsState> = {}): InningsState {
  return makeState({
    legalBalls: over * 6 + ball,
    lastSeq: over * 6 + ball,
    currentBowlerId: "X",
    previousBowlerId: over > 0 ? "Y" : null,
    ...overrides,
  });
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const key of Object.keys(value)) deepFreeze((value as Record<string, unknown>)[key]);
    Object.freeze(value);
  }
  return value;
}

describe("applyDelivery: runs, extras and legal balls", () => {
  it("1. normal legal dot ball", () => {
    const state = makeState();
    const { state: next, delivery } = play(state);

    expect(next).toEqual({
      ...state,
      legalBalls: 1,
      lastSeq: 1,
      currentBowlerId: "X",
    });
    expect(delivery).toEqual({
      ...makeInput(state),
      runsAfter: 0,
      wicketsAfter: 0,
      legalBallsAfter: 1,
    });
  });

  it("2. wide: one penalty run, not a legal ball, not faced, charged to the bowler", () => {
    const input = makeInput(makeState(), { widePenalty: 1 });
    const { state: next, delivery } = applyDelivery(makeState(), input, config);

    expect(next.runs).toBe(1);
    expect(next.legalBalls).toBe(0);
    expect(next.strikerId).toBe("A");
    expect(delivery.legalBallsAfter).toBe(0);
    expect(isLegalDelivery(input)).toBe(false);
    expect(isBallFaced(input)).toBe(false);
    expect(bowlerRunsConceded(input)).toBe(1);
  });

  it("3. wide with completed runs: penalty plus runs, completed runs rotate strike", () => {
    const input = makeInput(makeState(), { widePenalty: 1, wideCompletedRuns: 1 });
    const { state: next } = applyDelivery(makeState(), input, config);

    expect(next.runs).toBe(2);
    expect(next.legalBalls).toBe(0);
    expect(teamRunsAdded(input)).toBe(2);
    expect(bowlerRunsConceded(input)).toBe(2);
    expect(completedRunningRuns(input)).toBe(1);
    expect(next.strikerId).toBe("B");
    expect(next.nonStrikerId).toBe("A");
  });

  it("4. no-ball with bat runs: not legal, faced by the batter, all charged to the bowler", () => {
    const input = makeInput(makeState(), { noBallPenalty: 1, runsBat: 4 });
    const { state: next } = applyDelivery(makeState(), input, config);

    expect(next.runs).toBe(5);
    expect(next.legalBalls).toBe(0);
    expect(isLegalDelivery(input)).toBe(false);
    expect(isBallFaced(input)).toBe(true);
    expect(bowlerRunsConceded(input)).toBe(5);
    expect(next.strikerId).toBe("A");
  });

  it("5. no-ball combined with byes: byes not charged to the bowler", () => {
    const input = makeInput(makeState(), { noBallPenalty: 1, byeRuns: 2 });
    const { state: next } = applyDelivery(makeState(), input, config);

    expect(next.runs).toBe(3);
    expect(next.legalBalls).toBe(0);
    expect(bowlerRunsConceded(input)).toBe(1);
    expect(next.strikerId).toBe("A"); // 2 completed runs: no change
  });

  it("6. no-ball combined with leg-byes: leg-byes not charged to the bowler", () => {
    const input = makeInput(makeState(), { noBallPenalty: 1, legByeRuns: 1 });
    const { state: next } = applyDelivery(makeState(), input, config);

    expect(next.runs).toBe(2);
    expect(next.legalBalls).toBe(0);
    expect(bowlerRunsConceded(input)).toBe(1);
    expect(next.strikerId).toBe("B"); // 1 completed run
  });

  it("7. bye: legal ball, team runs, not charged to the bowler", () => {
    const input = makeInput(makeState(), { byeRuns: 2 });
    const { state: next } = applyDelivery(makeState(), input, config);

    expect(next.runs).toBe(2);
    expect(next.legalBalls).toBe(1);
    expect(isLegalDelivery(input)).toBe(true);
    expect(bowlerRunsConceded(input)).toBe(0);
  });

  it("8. leg-bye: legal ball, team runs, not charged to the bowler", () => {
    const input = makeInput(makeState(), { legByeRuns: 3 });
    const { state: next } = applyDelivery(makeState(), input, config);

    expect(next.runs).toBe(3);
    expect(next.legalBalls).toBe(1);
    expect(bowlerRunsConceded(input)).toBe(0);
    expect(next.strikerId).toBe("B");
  });

  it("returns running totals on the delivery", () => {
    const state = midOver(2, 3, { runs: 40, wickets: 2 });
    const { delivery } = play(state, { runsBat: 2 });
    expect(delivery).toMatchObject({ runsAfter: 42, wicketsAfter: 2, legalBallsAfter: 16 });
  });
});

describe("applyDelivery: strike rotation", () => {
  it("9. odd completed runs change strike", () => {
    const one = play(makeState(), { runsBat: 1 }).state;
    expect([one.strikerId, one.nonStrikerId]).toEqual(["B", "A"]);

    const three = play(makeState(), { runsBat: 3 }).state;
    expect([three.strikerId, three.nonStrikerId]).toEqual(["B", "A"]);

    const two = play(makeState(), { runsBat: 2 }).state;
    expect([two.strikerId, two.nonStrikerId]).toEqual(["A", "B"]);
  });

  it("10. penalty runs do not cause a strike change", () => {
    const wide = play(makeState(), { widePenalty: 1 }).state;
    expect(wide.strikerId).toBe("A");

    const noBall = play(makeState(), { noBallPenalty: 1 }).state;
    expect(noBall.strikerId).toBe("A");

    // No-ball + 2 run: 3 team runs, but only 2 completed.
    const noBallTwo = play(makeState(), { noBallPenalty: 1, runsBat: 2 }).state;
    expect(noBallTwo.runs).toBe(3);
    expect(noBallTwo.strikerId).toBe("A");
  });

  it("boundaries off the bat are not running runs", () => {
    expect(completedRunningRuns(makeInput(makeState(), { runsBat: 4 }))).toBe(0);
    expect(completedRunningRuns(makeInput(makeState(), { runsBat: 6 }))).toBe(0);
    expect(completedRunningRuns(makeInput(makeState(), { runsBat: 5 }))).toBe(5);
  });

  it("11. over-end strike change after a dot ball on the sixth legal ball", () => {
    const { state: next } = play(midOver(0, 5));
    expect(next.legalBalls).toBe(6);
    expect([next.strikerId, next.nonStrikerId]).toEqual(["B", "A"]);
  });

  it("no over-end change on a wide after the fifth legal ball", () => {
    const { state: next } = play(midOver(0, 5), { widePenalty: 1 });
    expect(next.legalBalls).toBe(5);
    expect(next.strikerId).toBe("A");
    expect(next.currentBowlerId).toBe("X");
  });

  it("12. single on the final legal ball of an over applies both strike changes", () => {
    const { state: next } = play(midOver(0, 5), { runsBat: 1 });
    // Single: A -> non-striker; over end: A back on strike.
    expect([next.strikerId, next.nonStrikerId]).toEqual(["A", "B"]);
    expect(next.legalBalls).toBe(6);
  });
});

describe("applyDelivery: wickets", () => {
  it("13. wicket replaces the dismissed striker with the next batter", () => {
    const input = makeInput(makeState(), { wicketType: "bowled", playerOutId: "A", nextBatterId: "C" });
    const { state: next, delivery } = applyDelivery(makeState(), input, config);

    expect(next.wickets).toBe(1);
    expect([next.strikerId, next.nonStrikerId]).toEqual(["C", "B"]);
    expect(delivery.wicketsAfter).toBe(1);
    expect(isBowlerWicket(input)).toBe(true);
  });

  it("wicket on the sixth ball: replacement first, then over-end change", () => {
    const { state: next } = play(midOver(0, 5), {
      wicketType: "caught",
      playerOutId: "A",
      nextBatterId: "C",
    });
    expect([next.strikerId, next.nonStrikerId]).toEqual(["B", "C"]);
  });

  it("14. run-out is not credited to the bowler; figures are derived from deliveries", () => {
    let state = makeState();
    const deliveries: Delivery[] = [];
    const step = (overrides: Partial<DeliveryInput>): void => {
      const result = play(state, overrides);
      deliveries.push(result.delivery);
      state = result.state;
    };

    // Non-striker B run out after one completed run: strike changes first
    // (B -> striker end), then B's position is taken by C.
    step({ runsBat: 1, wicketType: "runOut", playerOutId: "B", nextBatterId: "C" });
    expect(state.wickets).toBe(1);
    expect([state.strikerId, state.nonStrikerId]).toEqual(["C", "A"]);
    expect(isBowlerWicket(deliveries[0]!)).toBe(false);

    step({ wicketType: "lbw", playerOutId: "C", nextBatterId: "D" });
    step({ byeRuns: 1 });
    step({ noBallPenalty: 1, runsBat: 2 });
    step({ widePenalty: 1, wicketType: "runOut", playerOutId: "A", nextBatterId: "E" });

    expect(deriveBowlerFigures(deliveries, "X")).toEqual({
      legalBalls: 3,
      runsConceded: 1 + 0 + 0 + 3 + 1,
      wickets: 1, // lbw only
    });
    expect(deriveBowlerFigures(deliveries, "Y")).toEqual({ legalBalls: 0, runsConceded: 0, wickets: 0 });
    expect(state.wickets).toBe(3);
  });

  it("run-out of the striker with no runs replaces the striker", () => {
    const { state: next } = play(makeState(), { wicketType: "runOut", playerOutId: "A", nextBatterId: "C" });
    expect([next.strikerId, next.nonStrikerId]).toEqual(["C", "B"]);
  });

  it("stumped off a wide counts as a wicket but not a legal ball", () => {
    const { state: next } = play(makeState(), {
      widePenalty: 1,
      wicketType: "stumped",
      playerOutId: "A",
      nextBatterId: "C",
    });
    expect(next).toMatchObject({ runs: 1, wickets: 1, legalBalls: 0, strikerId: "C" });
  });

  it("run-out off a no-ball is allowed", () => {
    const { state: next } = play(makeState(), {
      noBallPenalty: 1,
      runsBat: 1,
      wicketType: "runOut",
      playerOutId: "A",
      nextBatterId: "C",
    });
    expect(next).toMatchObject({ runs: 2, wickets: 1, legalBalls: 0 });
    expect([next.strikerId, next.nonStrikerId]).toEqual(["B", "C"]);
  });
});

describe("applyDelivery: end of innings", () => {
  it("15. all out at maxWickets with null nextBatterId", () => {
    const state = midOver(3, 2, { wickets: 9 });
    const { state: next } = play(state, { wicketType: "bowled", playerOutId: "A", nextBatterId: null });
    expect(next.isCompleted).toBe(true);
    expect(next.wickets).toBe(10);
  });

  it("all out rejects a next batter", () => {
    const state = midOver(3, 2, { wickets: 9 });
    expectRejected(state, { wicketType: "bowled", playerOutId: "A", nextBatterId: "L" }, "INVALID_NEXT_BATTER");
  });

  it("16. innings ends when the target is reached", () => {
    const state = midOver(10, 2, { innings: 2, runs: 148, target: 150 });
    const { state: next } = play(state, { runsBat: 2 });
    expect(next.isCompleted).toBe(true);
    expect(next.runs).toBe(150);
  });

  it("target not yet reached keeps the innings open", () => {
    const state = midOver(10, 2, { innings: 2, runs: 148, target: 150 });
    expect(play(state, { runsBat: 1 }).state.isCompleted).toBe(false);
  });

  it("target reached by penalty runs alone", () => {
    const state = midOver(10, 2, { innings: 2, runs: 149, target: 150 });
    const { state: next } = play(state, { widePenalty: 1 });
    expect(next.isCompleted).toBe(true);
  });

  it("run-out on the winning run needs a null next batter", () => {
    const state = midOver(10, 2, { innings: 2, runs: 149, target: 150 });
    const winning = { runsBat: 1, wicketType: "runOut", playerOutId: "B" } as const;
    expectRejected(state, { ...winning, nextBatterId: "C" }, "INVALID_NEXT_BATTER");
    const { state: next } = play(state, { ...winning, nextBatterId: null });
    expect(next).toMatchObject({ isCompleted: true, runs: 150, wickets: 1 });
  });

  it("innings ends after maxLegalBalls", () => {
    const cfg: InningsConfig = { maxLegalBalls: 12, maxWickets: 10 };
    const { state: next } = play(midOver(1, 5), { runsBat: 1 }, cfg);
    expect(next.isCompleted).toBe(true);
    expect(next.legalBalls).toBe(12);
  });

  it("17. wicket on the final legal ball requires a null next batter", () => {
    const cfg: InningsConfig = { maxLegalBalls: 6, maxWickets: 10 };
    const state = midOver(0, 5);
    const wicket = { wicketType: "caught", playerOutId: "A" } as const;

    expectRejected(state, { ...wicket, nextBatterId: "C" }, "INVALID_NEXT_BATTER", cfg);
    const { state: next } = play(state, { ...wicket, nextBatterId: null }, cfg);
    expect(next).toMatchObject({ isCompleted: true, wickets: 1, legalBalls: 6 });
  });

  it("23. completed innings rejects further deliveries", () => {
    const cfg: InningsConfig = { maxLegalBalls: 6, maxWickets: 10 };
    const { state: done } = play(midOver(0, 5), {}, cfg);
    expect(done.isCompleted).toBe(true);
    expectRejected(done, { bowlerId: "Y" }, "INNINGS_COMPLETED", cfg);
    expectRejected(makeState({ wickets: 10, isCompleted: true }), {}, "INNINGS_COMPLETED");
  });
});

describe("applyDelivery: sequence, over and batter checks", () => {
  it("18. duplicate sequence rejected", () => {
    expectRejected(midOver(0, 3), { seq: 3 }, "INVALID_SEQUENCE");
  });

  it("19. missing sequence rejected", () => {
    expectRejected(midOver(0, 3), { seq: 5 }, "INVALID_SEQUENCE");
  });

  it("20. wrong over rejected", () => {
    expectRejected(midOver(0, 5), { over: 1 }, "WRONG_OVER");
    expectRejected(midOver(2, 0, { currentBowlerId: null }), { over: 1, bowlerId: "X" }, "WRONG_OVER");
  });

  it("21. wrong striker or non-striker rejected", () => {
    expectRejected(makeState(), { strikerId: "B", nonStrikerId: "A" }, "BATTER_MISMATCH");
    expectRejected(makeState(), { strikerId: "C" }, "BATTER_MISMATCH");
    expectRejected(makeState(), { nonStrikerId: "C" }, "BATTER_MISMATCH");
  });

  it("rejects a delivery for another match, loop or innings", () => {
    expectRejected(makeState(), { matchId: "m2" }, "CONTEXT_MISMATCH");
    expectRejected(makeState(), { loopNo: 2 }, "CONTEXT_MISMATCH");
    expectRejected(makeState(), { innings: 2 }, "CONTEXT_MISMATCH");
  });
});

describe("applyDelivery: bowler transitions", () => {
  it("sixth legal ball by the current bowler is accepted and ends the over", () => {
    const { state: next } = play(midOver(0, 5), { bowlerId: "X" });
    expect(next.currentBowlerId).toBeNull();
    expect(next.previousBowlerId).toBe("X");
  });

  it("22. the previous over's bowler cannot start the next over", () => {
    const { state: endOfOver } = play(midOver(0, 5));
    expectRejected(endOfOver, { bowlerId: "X" }, "INVALID_BOWLER");
    expectRejected(endOfOver, { bowlerId: "X", widePenalty: 1 }, "INVALID_BOWLER");
  });

  it("a different bowler starts the next over", () => {
    const { state: endOfOver } = play(midOver(0, 5));
    const { state: next } = play(endOfOver, { bowlerId: "Y" });
    expect(next.currentBowlerId).toBe("Y");
    expect(next.previousBowlerId).toBe("X");
    expect(next.legalBalls).toBe(7);
  });

  it("a wide at the start of an over still assigns the over's bowler", () => {
    const start = makeState({ legalBalls: 6, lastSeq: 6, previousBowlerId: "X", strikerId: "B", nonStrikerId: "A" });
    const { state: afterWide } = play(start, { bowlerId: "Y", widePenalty: 1 });
    expect(afterWide.currentBowlerId).toBe("Y");
    expect(afterWide.legalBalls).toBe(6);
    expectRejected(afterWide, { bowlerId: "Z" }, "INVALID_BOWLER");
  });

  it("the bowler cannot change mid-over", () => {
    expectRejected(midOver(1, 3), { bowlerId: "Z" }, "INVALID_BOWLER");
  });

  it("the first over can be bowled by anyone", () => {
    expect(play(makeState(), { bowlerId: "Z" }).state.currentBowlerId).toBe("Z");
  });

  it("the bowler may return after one over's gap", () => {
    let { state } = play(midOver(0, 5)); // X ends over 1
    for (let i = 0; i < 6; i += 1) state = play(state, { bowlerId: "Y" }).state;
    expect(state.previousBowlerId).toBe("Y");
    expect(play(state, { bowlerId: "X" }).state.currentBowlerId).toBe("X");
  });
});

describe("applyDelivery: input validation", () => {
  const state = makeState();

  it.each([
    ["runsBat", -1],
    ["runsBat", 1.5],
    ["runsBat", Number.NaN],
    ["runsBat", Number.POSITIVE_INFINITY],
    ["wideCompletedRuns", -2],
    ["byeRuns", 0.5],
    ["legByeRuns", -1],
    ["widePenalty", 2],
    ["widePenalty", -1],
    ["noBallPenalty", 0.5],
    ["noBallPenalty", 2],
  ] as const)("rejects %s = %s", (field, value) => {
    expectRejected(state, { [field]: value } as Partial<DeliveryInput>, "INVALID_RUNS");
  });

  it("rejects non-integer seq and over", () => {
    expectRejected(state, { seq: 1.5 }, "INVALID_SEQUENCE");
    expectRejected(state, { over: 0.5 }, "WRONG_OVER");
  });

  it.each<[string, Partial<DeliveryInput>]>([
    ["wide and no-ball together", { widePenalty: 1, noBallPenalty: 1 }],
    ["byes and leg-byes together", { byeRuns: 1, legByeRuns: 1 }],
    ["byes with bat runs", { byeRuns: 1, runsBat: 1 }],
    ["leg-byes with bat runs", { legByeRuns: 2, runsBat: 1 }],
    ["wide with bat runs", { widePenalty: 1, runsBat: 1 }],
    ["wide with byes", { widePenalty: 1, byeRuns: 1 }],
    ["wide with leg-byes", { widePenalty: 1, legByeRuns: 1 }],
    ["wide completed runs without a wide", { wideCompletedRuns: 1 }],
  ])("rejects %s", (_label, overrides) => {
    expectRejected(state, overrides, "INVALID_EXTRAS");
  });

  it.each<[string, Partial<DeliveryInput>]>([
    ["bowled off a wide", { widePenalty: 1, wicketType: "bowled", playerOutId: "A", nextBatterId: "C" }],
    ["caught off a wide", { widePenalty: 1, wicketType: "caught", playerOutId: "A", nextBatterId: "C" }],
    ["lbw off a wide", { widePenalty: 1, wicketType: "lbw", playerOutId: "A", nextBatterId: "C" }],
    ["bowled off a no-ball", { noBallPenalty: 1, wicketType: "bowled", playerOutId: "A", nextBatterId: "C" }],
    ["caught off a no-ball", { noBallPenalty: 1, wicketType: "caught", playerOutId: "A", nextBatterId: "C" }],
    ["lbw off a no-ball", { noBallPenalty: 1, wicketType: "lbw", playerOutId: "A", nextBatterId: "C" }],
    ["stumped off a no-ball", { noBallPenalty: 1, wicketType: "stumped", playerOutId: "A", nextBatterId: "C" }],
    ["hit wicket off a no-ball", { noBallPenalty: 1, wicketType: "hitWicket", playerOutId: "A", nextBatterId: "C" }],
    ["non-striker out other than run-out", { wicketType: "caught", playerOutId: "B", nextBatterId: "C" }],
    ["player out not at the crease", { wicketType: "bowled", playerOutId: "Q", nextBatterId: "C" }],
    ["wicket without a player out", { wicketType: "bowled", playerOutId: null, nextBatterId: "C" }],
    ["player out without a wicket type", { playerOutId: "A", nextBatterId: "C" }],
    ["unknown wicket type", { wicketType: "obstructing" as never, playerOutId: "A", nextBatterId: "C" }],
  ])("rejects %s", (_label, overrides) => {
    expectRejected(state, overrides, "INVALID_WICKET");
  });

  it.each<[string, Partial<DeliveryInput>]>([
    ["missing next batter when the innings continues", { wicketType: "bowled", playerOutId: "A", nextBatterId: null }],
    ["next batter is the dismissed batter", { wicketType: "bowled", playerOutId: "A", nextBatterId: "A" }],
    ["next batter is the other batter", { wicketType: "bowled", playerOutId: "A", nextBatterId: "B" }],
    ["next batter without a wicket", { nextBatterId: "C" }],
    ["empty next batter id", { wicketType: "bowled", playerOutId: "A", nextBatterId: "" }],
  ])("rejects %s", (_label, overrides) => {
    expectRejected(state, overrides, "INVALID_NEXT_BATTER");
  });

  it.each<InningsConfig>([
    { maxLegalBalls: 0, maxWickets: 10 },
    { maxLegalBalls: 120, maxWickets: 0 },
    { maxLegalBalls: 1.5, maxWickets: 10 },
    { maxLegalBalls: 120, maxWickets: Number.NaN },
  ])("rejects invalid config %o", (cfg) => {
    expectRejected(state, {}, "INVALID_CONFIG", cfg);
  });
});

describe("applyDelivery: dismissed batters", () => {
  it("records the dismissed striker", () => {
    const { state: next } = play(makeState(), { wicketType: "bowled", playerOutId: "A", nextBatterId: "C" });
    expect(next.dismissedBatterIds).toEqual(["A"]);
  });

  it("records a run-out non-striker and appends in order", () => {
    const state = makeState({ wickets: 1, dismissedBatterIds: ["Q"], lastSeq: 1 });
    const { state: next } = play(state, { runsBat: 1, wicketType: "runOut", playerOutId: "B", nextBatterId: "C" });
    expect(next.dismissedBatterIds).toEqual(["Q", "B"]);
    expect(state.dismissedBatterIds).toEqual(["Q"]);
  });

  it("records the batter dismissed by an innings-ending wicket", () => {
    const state = midOver(3, 2, { wickets: 9 });
    const { state: next } = play(state, { wicketType: "lbw", playerOutId: "A", nextBatterId: null });
    expect(next.dismissedBatterIds).toEqual([...state.dismissedBatterIds, "A"]);
  });

  it("leaves the history unchanged without a wicket, as a new array", () => {
    const state = makeState({ wickets: 1, dismissedBatterIds: ["Q"], lastSeq: 1 });
    const { state: next } = play(state, { runsBat: 2 });
    expect(next.dismissedBatterIds).toEqual(["Q"]);
    expect(next.dismissedBatterIds).not.toBe(state.dismissedBatterIds);
  });

  it("is not updated by a rejected wicket", () => {
    const state = makeState();
    expectRejected(state, { wicketType: "caught", playerOutId: "A", nextBatterId: "C", runsBat: 1 }, "INVALID_WICKET");
    expect(state.dismissedBatterIds).toEqual([]);
  });

  it("rejects a previously dismissed batter as the next batter", () => {
    const state = makeState({ wickets: 2, dismissedBatterIds: ["Q", "R"], lastSeq: 2 });
    expectRejected(state, { wicketType: "bowled", playerOutId: "A", nextBatterId: "R" }, "INVALID_NEXT_BATTER");
  });

  it("rejects a batter dismissed earlier in the same flow", () => {
    let { state } = play(makeState(), { wicketType: "bowled", playerOutId: "A", nextBatterId: "C" });
    expectRejected(state, { wicketType: "bowled", playerOutId: "C", nextBatterId: "A" }, "INVALID_NEXT_BATTER");
    state = play(state, { wicketType: "bowled", playerOutId: "C", nextBatterId: "D" }).state;
    expect(state.dismissedBatterIds).toEqual(["A", "C"]);
  });
});

describe("applyDelivery: dismissal-specific run rules", () => {
  // Ball-ending dismissals: only penalty runs can be scored on the ball.
  const out = (wicketType: DeliveryInput["wicketType"]): Partial<DeliveryInput> => ({
    wicketType,
    playerOutId: "A",
    nextBatterId: "C",
  });

  it.each<[string, Partial<DeliveryInput>]>([
    ["bowled", out("bowled")],
    ["caught", out("caught")],
    ["lbw", out("lbw")],
    ["stumped", out("stumped")],
    ["stumped off a wide", { ...out("stumped"), widePenalty: 1 }],
    ["hit wicket", out("hitWicket")],
    ["hit wicket off a wide", { ...out("hitWicket"), widePenalty: 1 }],
    ["run-out with no runs", out("runOut")],
    ["run-out after bat runs", { ...out("runOut"), runsBat: 2 }],
    ["run-out after 3 bat runs", { ...out("runOut"), runsBat: 3 }],
    ["run-out after byes", { ...out("runOut"), byeRuns: 1 }],
    ["run-out after leg-byes", { ...out("runOut"), legByeRuns: 2 }],
    ["run-out off a wide after completed runs", { ...out("runOut"), widePenalty: 1, wideCompletedRuns: 1 }],
    ["run-out off a no-ball after bat runs", { ...out("runOut"), noBallPenalty: 1, runsBat: 1 }],
    ["run-out off a no-ball after byes", { ...out("runOut"), noBallPenalty: 1, byeRuns: 1 }],
  ])("accepts %s", (_label, overrides) => {
    expect(play(makeState(), overrides).state.wickets).toBe(1);
  });

  it.each<[string, Partial<DeliveryInput>]>([
    ["caught with bat runs", { ...out("caught"), runsBat: 1 }],
    ["caught with byes", { ...out("caught"), byeRuns: 1 }],
    ["caught with leg-byes", { ...out("caught"), legByeRuns: 1 }],
    ["bowled with bat runs", { ...out("bowled"), runsBat: 1 }],
    ["bowled with byes", { ...out("bowled"), byeRuns: 2 }],
    ["bowled with leg-byes", { ...out("bowled"), legByeRuns: 1 }],
    ["lbw with bat runs", { ...out("lbw"), runsBat: 2 }],
    ["lbw with byes", { ...out("lbw"), byeRuns: 1 }],
    ["lbw with leg-byes", { ...out("lbw"), legByeRuns: 4 }],
    ["stumped with bat runs", { ...out("stumped"), runsBat: 1 }],
    ["stumped with byes", { ...out("stumped"), byeRuns: 1 }],
    ["stumped with leg-byes", { ...out("stumped"), legByeRuns: 1 }],
    ["stumped off a wide with completed runs", { ...out("stumped"), widePenalty: 1, wideCompletedRuns: 1 }],
    ["hit wicket with bat runs", { ...out("hitWicket"), runsBat: 1 }],
    ["hit wicket with byes", { ...out("hitWicket"), byeRuns: 1 }],
    ["hit wicket with leg-byes", { ...out("hitWicket"), legByeRuns: 1 }],
    ["hit wicket off a wide with completed runs", { ...out("hitWicket"), widePenalty: 1, wideCompletedRuns: 2 }],
    ["run-out after a four off the bat", { ...out("runOut"), runsBat: 4 }],
    ["run-out after a six off the bat", { ...out("runOut"), runsBat: 6 }],
    ["run-out off a no-ball after a boundary", { ...out("runOut"), noBallPenalty: 1, runsBat: 4 }],
  ])("rejects %s", (_label, overrides) => {
    expectRejected(makeState(), overrides, "INVALID_WICKET");
  });
});

describe("applyDelivery: bowler identity", () => {
  it("rejects the striker as bowler", () => {
    expectRejected(makeState(), { bowlerId: "A" }, "INVALID_BOWLER");
  });

  it("rejects the non-striker as bowler", () => {
    expectRejected(makeState(), { bowlerId: "B" }, "INVALID_BOWLER");
  });

  it("rejects an empty bowler id", () => {
    expectRejected(makeState(), { bowlerId: "" }, "INVALID_BOWLER");
  });
});

describe("applyDelivery: innings state validation", () => {
  function expectInvalidState(overrides: Partial<InningsState>, cfg: InningsConfig = config): void {
    const state = makeState(overrides);
    let caught: unknown;
    try {
      applyDelivery(state, makeInput(state), cfg);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ScoringError);
    expect((caught as ScoringError).code).toBe("INVALID_STATE");
  }

  it.each<[string, Partial<InningsState>]>([
    ["negative runs", { runs: -1 }],
    ["fractional runs", { runs: 1.5 }],
    ["negative wickets", { wickets: -1, dismissedBatterIds: [] }],
    ["fractional wickets", { wickets: 0.5, dismissedBatterIds: [] }],
    ["NaN legal balls", { legalBalls: Number.NaN }],
    ["negative lastSeq", { lastSeq: -1 }],
    ["fractional lastSeq", { lastSeq: 2.5 }],
    ["lastSeq below legal balls", { legalBalls: 4, lastSeq: 3, currentBowlerId: "X" }],
    ["empty matchId", { matchId: "" }],
    ["negative loopNo", { loopNo: -1 }],
    ["fractional innings", { innings: 1.5 }],
    ["non-boolean isCompleted", { isCompleted: "no" as never }],
  ])("rejects %s", (_label, overrides) => {
    expectInvalidState(overrides);
  });

  it.each<[string, Partial<InningsState>]>([
    ["empty striker id", { strikerId: "" }],
    ["non-string non-striker id", { nonStrikerId: 7 as never }],
    ["identical striker and non-striker", { nonStrikerId: "A" }],
    ["dismissed striker at the crease", { wickets: 1, dismissedBatterIds: ["A"] }],
    ["dismissed non-striker at the crease", { wickets: 1, dismissedBatterIds: ["B"] }],
    ["dismissed history shorter than wickets", { wickets: 2, dismissedBatterIds: ["Q"] }],
    ["dismissed history longer than wickets", { wickets: 0, dismissedBatterIds: ["Q"] }],
    ["duplicate dismissed batter", { wickets: 2, dismissedBatterIds: ["Q", "Q"] }],
    ["empty dismissed batter id", { wickets: 1, dismissedBatterIds: [""] }],
    ["dismissed history not an array", { dismissedBatterIds: "Q" as never }],
  ])("rejects %s", (_label, overrides) => {
    expectInvalidState(overrides);
  });

  it("rejects wickets above maxWickets and legal balls above maxLegalBalls", () => {
    expectInvalidState({ wickets: 11, isCompleted: true });
    expectInvalidState({ legalBalls: 126, lastSeq: 126, previousBowlerId: "X", isCompleted: true });
  });

  it.each<[string, Partial<InningsState>]>([
    ["no current bowler mid-over", { legalBalls: 3, lastSeq: 3, currentBowlerId: null }],
    ["previous bowler during the first over", { legalBalls: 2, lastSeq: 2, currentBowlerId: "X", previousBowlerId: "Y" }],
    ["previous bowler before the first ball", { previousBowlerId: "Y" }],
    ["no previous bowler after the first over", { legalBalls: 6, lastSeq: 6, previousBowlerId: null }],
    ["no previous bowler mid-way through a later over", { legalBalls: 9, lastSeq: 9, currentBowlerId: "X" }],
    ["current bowler equal to the previous bowler", { legalBalls: 8, lastSeq: 8, currentBowlerId: "X", previousBowlerId: "X" }],
    ["empty current bowler id", { legalBalls: 1, lastSeq: 1, currentBowlerId: "" }],
    ["current bowler who is batting", { legalBalls: 1, lastSeq: 1, currentBowlerId: "A" }],
  ])("rejects bowler state: %s", (_label, overrides) => {
    expectInvalidState(overrides);
  });

  it.each<[string, Partial<InningsState>]>([
    ["zero target", { target: 0 }],
    ["negative target", { target: -10 }],
    ["fractional target", { target: 10.5 }],
    ["open innings that has reached its target", { innings: 2, runs: 150, target: 150 }],
    ["open innings with all wickets down", { wickets: 10 }],
    ["open innings with all legal balls bowled", { legalBalls: 120, lastSeq: 120, previousBowlerId: "X" }],
  ])("rejects target/completion state: %s", (_label, overrides) => {
    expectInvalidState(overrides);
  });

  it("accepts valid states at each bowler phase", () => {
    // Start of innings; after a wide opening an over; mid-over; between overs.
    expect(() => play(makeState())).not.toThrow();
    expect(() => play(makeState({ lastSeq: 1, currentBowlerId: "X" }))).not.toThrow();
    expect(() => play(midOver(4, 3))).not.toThrow();
    expect(() => play(makeState({ legalBalls: 12, lastSeq: 14, previousBowlerId: "Y" }))).not.toThrow();
  });

  it("rejects a completed state that meets no end condition", () => {
    expectInvalidState({ isCompleted: true });
    expectInvalidState({ wickets: 9, legalBalls: 119, lastSeq: 119, currentBowlerId: "X", previousBowlerId: "Y", isCompleted: true });
    expectInvalidState({ innings: 2, runs: 149, target: 150, isCompleted: true });
  });

  it.each<[string, Partial<InningsState>]>([
    ["all out", { wickets: 10, legalBalls: 45, lastSeq: 47, currentBowlerId: "X", previousBowlerId: "Y" }],
    // The last batter dismissed stays at the crease once the innings is over.
    ["all out with the dismissed batter at the crease", { wickets: 10, dismissedBatterIds: [...Array.from({ length: 9 }, (_, i) => `out${i + 1}`), "A"] }],
    ["maxLegalBalls reached", { legalBalls: 120, lastSeq: 124, previousBowlerId: "X" }],
    ["target reached", { innings: 2, runs: 151, target: 150, legalBalls: 70, lastSeq: 72, currentBowlerId: "X", previousBowlerId: "Y" }],
    ["target reached exactly", { innings: 2, runs: 150, target: 150, legalBalls: 66, lastSeq: 66, previousBowlerId: "Y" }],
  ])("accepts a completed state structurally (%s), then rejects as INNINGS_COMPLETED", (_label, overrides) => {
    expectRejected(makeState({ ...overrides, isCompleted: true }), {}, "INNINGS_COMPLETED");
  });

  it("a completed innings is rejected as completed, even when ended by a wicket", () => {
    const { state: allOut } = play(midOver(3, 2, { wickets: 9 }), {
      wicketType: "bowled",
      playerOutId: "A",
      nextBatterId: null,
    });
    // The dismissed batter stays at the crease in a finished innings.
    expect(allOut.strikerId).toBe("A");
    expect(allOut.dismissedBatterIds).toContain("A");
    expectRejected(allOut, {}, "INNINGS_COMPLETED");
  });
});

describe("applyDelivery: purity and replay", () => {
  it("24. does not mutate the input state or delivery input", () => {
    const state = midOver(0, 5, { runs: 10 });
    const input = makeInput(state, { runsBat: 1 });
    const stateCopy = structuredClone(state);
    const inputCopy = structuredClone(input);

    // Frozen inputs make any mutation throw (test files are strict-mode ESM).
    const result = applyDelivery(deepFreeze(state), deepFreeze(input), deepFreeze({ ...config }));

    expect(state).toEqual(stateCopy);
    expect(input).toEqual(inputCopy);
    expect(result.state).not.toBe(state);
    expect(result.delivery).not.toBe(input);
  });

  it("is deterministic", () => {
    const state = midOver(1, 2);
    const input = makeInput(state, { runsBat: 3 });
    expect(applyDelivery(state, input, config)).toEqual(applyDelivery(state, input, config));
  });

  it("25. replaying stored inputs reconstructs the incremental state exactly", () => {
    const cfg: InningsConfig = { maxLegalBalls: 18, maxWickets: 4 };
    const initial = makeState({ innings: 2, target: 500 });
    const bowlers = ["X", "Y", "X"];

    // Per over, the deliveries' overrides. `out` names which batter is
    // dismissed; the player ids are filled in from the live state below.
    type Step = Partial<DeliveryInput> & { out?: "striker" | "nonStriker" };
    const script: Step[][] = [
      [{ runsBat: 1 }, { widePenalty: 1 }, { runsBat: 4 }, { byeRuns: 1 }, { noBallPenalty: 1, runsBat: 2 }, {}, { runsBat: 1 }, {}],
      [
        { legByeRuns: 2 },
        { wicketType: "bowled", out: "striker" },
        { widePenalty: 1, wideCompletedRuns: 1 },
        { runsBat: 6 },
        { widePenalty: 1, wicketType: "stumped", out: "striker" },
        {},
        { noBallPenalty: 1, byeRuns: 1 },
        { runsBat: 3 },
        { legByeRuns: 1 },
      ],
      [
        { runsBat: 2 },
        { runsBat: 1, wicketType: "runOut", out: "nonStriker" },
        {},
        { widePenalty: 1 },
        { runsBat: 1 },
        { runsBat: 2 },
        { wicketType: "lbw", out: "striker" }, // 4th wicket on the 18th ball
      ],
    ];

    const reserves = ["C", "D", "E"]; // the last wicket gets no next batter
    let state = initial;
    const stored: DeliveryInput[] = [];
    const incremental: Delivery[] = [];

    script.forEach((over, overIndex) => {
      for (const { out, ...overrides } of over) {
        if (out) {
          overrides.playerOutId = out === "nonStriker" ? state.nonStrikerId : state.strikerId;
          overrides.nextBatterId = reserves.shift() ?? null;
        }
        const input = makeInput(state, { ...overrides, bowlerId: bowlers[overIndex]! });
        stored.push(input);
        const result = applyDelivery(state, input, cfg);
        incremental.push(result.delivery);
        state = result.state;
      }
    });

    expect(state.isCompleted).toBe(true);
    expect(state.legalBalls).toBe(18);
    expect(state.wickets).toBe(4);
    expect(state.dismissedBatterIds).toEqual(["A", "B", "C", "D"]);

    // Stored inputs are plain data: round-trip them as a database would.
    const fromStorage = JSON.parse(JSON.stringify(stored)) as DeliveryInput[];
    const replayed = replayDeliveries(initial, fromStorage, cfg);

    expect(replayed.state).toEqual(state);
    expect(replayed.state.dismissedBatterIds).toEqual(["A", "B", "C", "D"]);
    expect(replayed.deliveries).toEqual(incremental);

    // Manual sequential replay gives the same result.
    const manual = fromStorage.reduce((s, input) => applyDelivery(s, input, cfg).state, initial);
    expect(manual).toEqual(state);
  });

  it("replay stops on the first invalid stored input", () => {
    const initial = makeState();
    const first = makeInput(initial);
    const bad = { ...first, seq: 3 };
    expect(() => replayDeliveries(initial, [first, bad], config)).toThrow(ScoringError);
  });
});
