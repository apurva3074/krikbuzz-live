import { describe, expect, it } from "vitest";
import {
  applyDelivery,
  validateCompletedInnings,
  validateInningsState,
} from "../../src/modules/scoring/scoring.engine.js";
import { ScoringError, type ScoringErrorCode } from "../../src/modules/scoring/scoring.errors.js";
import type { DeliveryInput, InningsConfig, InningsState } from "../../src/modules/scoring/scoring.types.js";

// Batters A..L, bowlers X, Y.
const config: InningsConfig = { maxLegalBalls: 120, maxWickets: 10 };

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

/** A dot ball for `state`, used to compare with applyDelivery's verdict. */
function dot(state: InningsState): DeliveryInput {
  return {
    matchId: state.matchId,
    seq: state.lastSeq + 1,
    loopNo: state.loopNo,
    innings: state.innings,
    over: Math.floor(state.legalBalls / 6),
    strikerId: state.strikerId,
    nonStrikerId: state.nonStrikerId,
    bowlerId: state.currentBowlerId ?? (state.previousBowlerId === "X" ? "Y" : "X"),
    runsBat: 0,
    widePenalty: 0,
    wideCompletedRuns: 0,
    noBallPenalty: 0,
    byeRuns: 0,
    legByeRuns: 0,
    wicketType: null,
    playerOutId: null,
    nextBatterId: null,
  };
}

function codeOf(run: () => unknown): ScoringErrorCode | null {
  try {
    run();
    return null;
  } catch (error) {
    expect(error).toBeInstanceOf(ScoringError);
    return (error as ScoringError).code;
  }
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const key of Object.keys(value)) deepFreeze((value as Record<string, unknown>)[key]);
    Object.freeze(value);
  }
  return value;
}

const OPEN_VALID: [string, Partial<InningsState>][] = [
  ["start of innings", {}],
  ["after a wide opened the first over", { lastSeq: 1, runs: 1, currentBowlerId: "X" }],
  ["mid-over", { legalBalls: 27, lastSeq: 29, currentBowlerId: "X", previousBowlerId: "Y" }],
  ["between overs", { legalBalls: 12, lastSeq: 13, previousBowlerId: "Y" }],
  ["chasing below target", { innings: 2, runs: 149, target: 150, legalBalls: 100, lastSeq: 104, currentBowlerId: "X", previousBowlerId: "Y" }],
];

const COMPLETED_VALID: [string, Partial<InningsState>][] = [
  ["all out", { wickets: 10, legalBalls: 45, lastSeq: 47, currentBowlerId: "X", previousBowlerId: "Y" }],
  ["all out, dismissed batter at the crease", { wickets: 10, dismissedBatterIds: [...Array.from({ length: 9 }, (_, i) => `out${i + 1}`), "A"] }],
  ["all legal balls bowled", { legalBalls: 120, lastSeq: 124, previousBowlerId: "X" }],
  ["target reached", { innings: 2, runs: 151, target: 150, legalBalls: 70, lastSeq: 72, currentBowlerId: "X", previousBowlerId: "Y" }],
];

const INVALID: [string, Partial<InningsState>, InningsConfig?][] = [
  ["invalid config", {}, { maxLegalBalls: 0, maxWickets: 10 }],
  ["negative runs", { runs: -1 }],
  ["fractional legal balls", { legalBalls: 1.5 }],
  ["lastSeq below legal balls", { legalBalls: 4, lastSeq: 3, currentBowlerId: "X" }],
  ["same striker and non-striker", { nonStrikerId: "A" }],
  ["dismissed list shorter than wickets", { wickets: 2, dismissedBatterIds: ["Q"] }],
  ["no current bowler mid-over", { legalBalls: 3, lastSeq: 3 }],
  ["current bowler equal to previous", { legalBalls: 8, lastSeq: 8, currentBowlerId: "X", previousBowlerId: "X" }],
  ["zero target", { target: 0 }],
  ["open innings at an end condition", { wickets: 10 }],
  ["open innings with a dismissed striker", { wickets: 1, dismissedBatterIds: ["A"] }],
  ["completed innings with no end condition", { isCompleted: true }],
  ["completed innings with too many wickets", { wickets: 11, isCompleted: true }],
];

describe("validateInningsState", () => {
  it.each(OPEN_VALID)("accepts an open state: %s", (_label, overrides) => {
    expect(() => validateInningsState(makeState(overrides), config)).not.toThrow();
  });

  it.each(COMPLETED_VALID)("accepts a completed state: %s", (_label, overrides) => {
    expect(() => validateInningsState(makeState({ ...overrides, isCompleted: true }), config)).not.toThrow();
  });

  it.each(INVALID)("rejects %s", (_label, overrides, cfg = config) => {
    const code = codeOf(() => validateInningsState(makeState(overrides), cfg));
    expect(code).toBe(cfg === config ? "INVALID_STATE" : "INVALID_CONFIG");
  });

  it.each(INVALID)("agrees with applyDelivery on %s", (_label, overrides, cfg = config) => {
    const state = makeState(overrides);
    expect(codeOf(() => validateInningsState(state, cfg))).toBe(codeOf(() => applyDelivery(state, dot(state), cfg)));
  });

  it("accepts exactly the open states applyDelivery accepts, and completed states it reports as completed", () => {
    for (const [, overrides] of OPEN_VALID) {
      const state = makeState(overrides);
      expect(codeOf(() => applyDelivery(state, dot(state), config))).toBeNull();
    }
    for (const [, overrides] of COMPLETED_VALID) {
      const state = makeState({ ...overrides, isCompleted: true });
      expect(codeOf(() => applyDelivery(state, dot(state), config))).toBe("INNINGS_COMPLETED");
    }
  });

  it("accepts every state applyDelivery produces", () => {
    let state = makeState();
    const batters = "CDEFGHIJKL".split("");
    for (let i = 0; !state.isCompleted; i += 1) {
      const wicket = i % 7 === 6;
      const input: DeliveryInput = {
        ...dot(state),
        runsBat: wicket ? 0 : i % 3,
        ...(wicket ? { wicketType: "bowled" as const, playerOutId: state.strikerId, nextBatterId: batters.shift() ?? null } : {}),
      };
      if (wicket && state.wickets === config.maxWickets - 1) input.nextBatterId = null;
      state = applyDelivery(state, input, config).state;
      expect(() => validateInningsState(state, config)).not.toThrow();
    }
    expect(() => validateCompletedInnings(state, config)).not.toThrow();
  });

  it("does not mutate its arguments", () => {
    const state = deepFreeze(makeState({ legalBalls: 9, lastSeq: 9, currentBowlerId: "X", previousBowlerId: "Y" }));
    expect(() => validateInningsState(state, deepFreeze({ ...config }))).not.toThrow();
  });
});

describe("validateCompletedInnings", () => {
  it.each(COMPLETED_VALID)("accepts %s", (_label, overrides) => {
    expect(() => validateCompletedInnings(makeState({ ...overrides, isCompleted: true }), config)).not.toThrow();
  });

  it.each(OPEN_VALID)("rejects an open state: %s", (_label, overrides) => {
    expect(codeOf(() => validateCompletedInnings(makeState(overrides), config))).toBe("INVALID_STATE");
  });

  it("rejects an open state even when it has reached an end condition", () => {
    expect(codeOf(() => validateCompletedInnings(makeState({ wickets: 10 }), config))).toBe("INVALID_STATE");
  });

  // Marked completed, an open state at an end condition becomes valid.
  const invalidWhenCompleted = INVALID.filter(([label]) => label !== "open innings at an end condition");
  it.each(invalidWhenCompleted)("rejects %s", (_label, overrides, cfg = config) => {
    const code = codeOf(() => validateCompletedInnings(makeState({ ...overrides, isCompleted: true }), cfg));
    expect(code).toBe(cfg === config ? "INVALID_STATE" : "INVALID_CONFIG");
  });

  it("does not mutate its arguments", () => {
    const state = deepFreeze(makeState({ legalBalls: 120, lastSeq: 120, previousBowlerId: "X", isCompleted: true }));
    expect(() => validateCompletedInnings(state, deepFreeze({ ...config }))).not.toThrow();
  });
});
