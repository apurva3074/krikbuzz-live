/**
 * Which deliveries get AI commentary (COMMENTARY_BALLS).
 */
import { describe, expect, it } from "vitest";
import { parseEnv } from "../../src/config/env.schema.js";
import { isKeyDelivery, shouldComment } from "../../src/modules/commentary/commentary.selection.js";
import type { Delivery } from "../../src/modules/scoring/scoring.types.js";

/** A dot ball, the 2nd legal ball of the innings, unless overridden. */
function ball(overrides: Partial<Delivery> = {}): Delivery {
  return {
    matchId: "demo",
    seq: 2,
    loopNo: 1,
    innings: 1,
    over: 0,
    strikerId: "s",
    nonStrikerId: "n",
    bowlerId: "b",
    runsBat: 0,
    widePenalty: 0,
    wideCompletedRuns: 0,
    noBallPenalty: 0,
    byeRuns: 0,
    legByeRuns: 0,
    wicketType: null,
    playerOutId: null,
    nextBatterId: null,
    runsAfter: 0,
    wicketsAfter: 0,
    legalBallsAfter: 2,
    ...overrides,
  };
}

describe("key deliveries", () => {
  it.each([
    ["a four", ball({ runsBat: 4 })],
    ["a six", ball({ runsBat: 6 })],
    ["a four off a no-ball", ball({ runsBat: 4, noBallPenalty: 1 })],
    ["a wicket", ball({ wicketType: "bowled", playerOutId: "s", nextBatterId: "x" })],
    ["a run out off a wide", ball({ widePenalty: 1, wicketType: "runOut", playerOutId: "s", nextBatterId: "x" })],
    ["the ball that completes the first over", ball({ legalBallsAfter: 6 })],
    ["the ball that completes the 20th over", ball({ legalBallsAfter: 120, runsBat: 1 })],
  ])("%s is commented", (_label, delivery) => {
    expect(isKeyDelivery(delivery)).toBe(true);
  });

  it.each([
    ["a dot ball", ball()],
    ["a single", ball({ runsBat: 1 })],
    ["a three", ball({ runsBat: 3 })],
    ["a wide at the end of an over (not legal: the over is not done)", ball({ widePenalty: 1, legalBallsAfter: 6 })],
    ["a no-ball at the end of an over", ball({ noBallPenalty: 1, legalBallsAfter: 6 })],
    ["byes", ball({ byeRuns: 4 })],
  ])("%s is not", (_label, delivery) => {
    expect(isKeyDelivery(delivery)).toBe(false);
  });

  it("mode 'all' comments every ball; 'key' only key ones", () => {
    expect(shouldComment("all", ball())).toBe(true);
    expect(shouldComment("key", ball())).toBe(false);
    expect(shouldComment("key", ball({ runsBat: 6 }))).toBe(true);
  });

  it("an over of six balls has at most three AI calls when only its last ball is notable besides one boundary", () => {
    const over = [1, 2, 3, 4, 5, 6].map((n) => ball({ legalBallsAfter: n, runsBat: n === 3 ? 4 : 1 }));
    expect(over.filter(isKeyDelivery)).toHaveLength(2);
  });
});

describe("COMMENTARY_BALLS setting", () => {
  const base = { DATABASE_URL: "postgresql://u:p@localhost:5432/db", JWT_SECRET: "x".repeat(40) };

  it("defaults to key and accepts all; rejects anything else", () => {
    expect(parseEnv(base).COMMENTARY_BALLS).toBe("key");
    expect(parseEnv({ ...base, COMMENTARY_BALLS: "all" }).COMMENTARY_BALLS).toBe("all");
    expect(() => parseEnv({ ...base, COMMENTARY_BALLS: "some" })).toThrow(/COMMENTARY_BALLS must be one of/);
  });
});
