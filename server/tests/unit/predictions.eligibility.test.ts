import { describe, expect, it } from "vitest";
import { type EligibilityState, oversPerInnings, predictionEligibility } from "../../src/modules/predictions/predictions.eligibility.js";

const state = (overrides: Partial<EligibilityState> = {}): EligibilityState => ({
  matchStatus: "LIVE",
  loopNo: 3,
  innings: 1,
  maxLegalBalls: 120,
  isCompleted: false,
  lastStartedOver: null,
  ...overrides,
});

const open = { open: true };
const closed = (reason: string) => ({ open: false, reason });

describe("predictionEligibility", () => {
  it("opens every over of the current innings before the first ball", () => {
    expect(predictionEligibility(state(), { innings: 1, over: 0 })).toEqual(open);
    expect(predictionEligibility(state(), { innings: 1, over: 19 })).toEqual(open);
  });

  it("closes an over once any delivery of it is persisted, and every earlier over", () => {
    const s = state({ lastStartedOver: 4 });
    expect(predictionEligibility(s, { innings: 1, over: 4 })).toEqual(closed("OVER_STARTED"));
    expect(predictionEligibility(s, { innings: 1, over: 0 })).toEqual(closed("OVER_STARTED"));
    expect(predictionEligibility(s, { innings: 1, over: 5 })).toEqual(open);
  });

  it("allows over 0 of innings 2 during innings 1, and no other innings 2 over", () => {
    expect(predictionEligibility(state({ lastStartedOver: 19 }), { innings: 2, over: 0 })).toEqual(open);
    expect(predictionEligibility(state(), { innings: 2, over: 1 })).toEqual(closed("NOT_OPEN"));
  });

  it("closes innings 1 during innings 2", () => {
    expect(predictionEligibility(state({ innings: 2 }), { innings: 1, over: 19 })).toEqual(closed("OVER_STARTED"));
    expect(predictionEligibility(state({ innings: 2, lastStartedOver: 0 }), { innings: 2, over: 0 })).toEqual(closed("OVER_STARTED"));
    expect(predictionEligibility(state({ innings: 2, lastStartedOver: 0 }), { innings: 2, over: 1 })).toEqual(open);
  });

  it("rejects overs beyond the innings' limit as invalid", () => {
    expect(oversPerInnings(120)).toBe(20);
    expect(oversPerInnings(125)).toBe(21);
    expect(predictionEligibility(state(), { innings: 1, over: 20 })).toEqual(closed("INVALID_OVER"));
    expect(predictionEligibility(state(), { innings: 1, over: -1 })).toEqual(closed("INVALID_OVER"));
    expect(predictionEligibility(state(), { innings: 1, over: 1.5 })).toEqual(closed("INVALID_OVER"));
  });

  it.each(["UPCOMING", "COMPLETED"])("is not open while the match is %s", (matchStatus) => {
    expect(predictionEligibility(state({ matchStatus }), { innings: 1, over: 0 })).toEqual(closed("NOT_OPEN"));
  });
});
