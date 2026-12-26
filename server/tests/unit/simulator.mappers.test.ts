import { describe, expect, it } from "vitest";
import type { Ball, MatchState } from "../../src/generated/prisma/client.js";
import { ScoringError } from "../../src/modules/scoring/scoring.errors.js";
import type { Delivery, InningsState } from "../../src/modules/scoring/scoring.types.js";
import { DEMO_INNINGS_CONFIG } from "../../src/modules/simulator/simulator.config.js";
import { INT4_MAX } from "../../src/modules/simulator/simulator.innings.js";
import { SimulatorStateError, type SimulatorStateErrorCode } from "../../src/modules/simulator/simulator.errors.js";
import {
  ballInOver,
  deriveExtraType,
  dismissalToWicketType,
  fromBallRecord,
  fromMatchStateRecord,
  toBallCreateData,
  toDeliveryInput,
  toMatchStateCreateData,
  toMatchStateUpdateData,
  wicketTypeToDismissal,
} from "../../src/modules/simulator/simulator.mappers.js";
import { simulateMatch } from "../support/simulated-match.js";

const config = DEMO_INNINGS_CONFIG;

/** A mid-innings MatchState row with every nullable field set. */
const stateRecord: MatchState = {
  matchId: "m1",
  loopNo: 3,
  innings: 2,
  runs: 87,
  wickets: 2,
  legalBalls: 50,
  strikerId: "team2-p04",
  nonStrikerId: "team2-p02",
  currentBowlerId: "team1-p08",
  previousBowlerId: "team1-p10",
  dismissedBatterIds: ["team2-p01", "team2-p03"],
  target: 160,
  isCompleted: false,
  lastSeq: 731,
  maxLegalBalls: 120,
  maxWickets: 10,
  updatedAt: new Date("2026-12-25T00:00:00Z"),
};

/** A legal dot ball, first of the second over. */
const dot: Delivery = {
  matchId: "m1",
  seq: 10,
  loopNo: 1,
  innings: 1,
  over: 1,
  strikerId: "team1-p02",
  nonStrikerId: "team1-p01",
  bowlerId: "team2-p09",
  runsBat: 0,
  widePenalty: 0,
  wideCompletedRuns: 0,
  noBallPenalty: 0,
  byeRuns: 0,
  legByeRuns: 0,
  wicketType: null,
  playerOutId: null,
  nextBatterId: null,
  runsAfter: 12,
  wicketsAfter: 0,
  legalBallsAfter: 7,
};

function ballRecord(d: Delivery, overrides: Partial<Ball> = {}): Ball {
  return { id: "uuid-1", createdAt: new Date("2026-12-25T00:00:00Z"), ...toBallCreateData(d), ...overrides };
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

describe("MatchState mappers", () => {
  it("reads every field of a record into engine state and config", () => {
    expect(fromMatchStateRecord(stateRecord)).toEqual({
      state: {
        matchId: "m1",
        loopNo: 3,
        innings: 2,
        runs: 87,
        wickets: 2,
        legalBalls: 50,
        strikerId: "team2-p04",
        nonStrikerId: "team2-p02",
        currentBowlerId: "team1-p08",
        previousBowlerId: "team1-p10",
        lastSeq: 731,
        dismissedBatterIds: ["team2-p01", "team2-p03"],
        isCompleted: false,
        target: 160,
      },
      config: { maxLegalBalls: 120, maxWickets: 10 },
    });
  });

  it("round-trips a record (except updatedAt, which Prisma sets)", () => {
    const { state, config: cfg } = fromMatchStateRecord(stateRecord);
    const { updatedAt: _ignored, ...expected } = stateRecord;
    expect(toMatchStateCreateData(state, cfg)).toEqual(expected);
    const { matchId: _key, ...update } = expected;
    expect(toMatchStateUpdateData(state, cfg)).toEqual(update);
  });

  it("keeps null bowlers and a null target", () => {
    const record: MatchState = {
      ...stateRecord,
      innings: 1,
      target: null,
      legalBalls: 0,
      lastSeq: 731,
      currentBowlerId: null,
      previousBowlerId: null,
      strikerId: "team1-p01",
      nonStrikerId: "team1-p02",
      wickets: 0,
      dismissedBatterIds: [],
      runs: 0,
    };
    const { state, config: cfg } = fromMatchStateRecord(record);
    expect(state).toMatchObject({ currentBowlerId: null, previousBowlerId: null, target: null });
    expect(toMatchStateCreateData(state, cfg)).toMatchObject({ currentBowlerId: null, previousBowlerId: null, target: null });
  });

  it("copies the dismissed batters instead of sharing the array", () => {
    const { state, config: cfg } = fromMatchStateRecord(stateRecord);
    expect(state.dismissedBatterIds).not.toBe(stateRecord.dismissedBatterIds);
    expect(toMatchStateUpdateData(state, cfg).dismissedBatterIds).not.toBe(state.dismissedBatterIds);
  });

  it("does not validate on read: an inconsistent row is returned as it is", () => {
    const { state } = fromMatchStateRecord({ ...stateRecord, wickets: 9 });
    expect(state.wickets).toBe(9);
  });

  it("refuses to write a completed innings", () => {
    const state: InningsState = { ...fromMatchStateRecord(stateRecord).state, runs: 160, isCompleted: true };
    expectStateError(() => toMatchStateUpdateData(state, config), "INVALID_RECORD");
  });

  it("refuses to write a state the scoring engine rejects, keeping the engine error as cause", () => {
    const state: InningsState = { ...fromMatchStateRecord(stateRecord).state, nonStrikerId: "team2-p04" };
    const error = expectStateError(() => toMatchStateCreateData(state, config), "INVALID_RECORD");
    expect(error.cause).toBeInstanceOf(ScoringError);
  });
});

describe("MatchState write validation: simulator and database rules", () => {
  /** A valid mid-first-innings state (team 1 batting, team 2 bowling). */
  const firstInnings: InningsState = {
    matchId: "m1",
    loopNo: 2,
    innings: 1,
    runs: 40,
    wickets: 1,
    legalBalls: 33,
    strikerId: "team1-p03",
    nonStrikerId: "team1-p02",
    currentBowlerId: "team2-p09",
    previousBowlerId: "team2-p07",
    lastSeq: 300,
    dismissedBatterIds: ["team1-p01"],
    isCompleted: false,
    target: null,
  };

  it("accepts the valid states used below", () => {
    expect(() => toMatchStateCreateData(firstInnings, config)).not.toThrow();
    expect(() => toMatchStateCreateData(fromMatchStateRecord(stateRecord).state, config)).not.toThrow();
  });

  it.each<[string, Partial<InningsState>]>([
    ["loop 0", { loopNo: 0 }],
    ["innings 3", { innings: 3 }],
    ["innings 0", { innings: 0 }],
    ["a first innings with a target", { target: 200 }],
    ["a lastSeq with no room for the next seq", { lastSeq: INT4_MAX }],
  ])("rejects invalid simulator numbering: %s", (_label, overrides) => {
    expectStateError(() => toMatchStateCreateData({ ...firstInnings, ...overrides }, config), "INVALID_RECORD");
    expectStateError(() => toMatchStateUpdateData({ ...firstInnings, ...overrides }, config), "INVALID_RECORD");
  });

  it("rejects a second innings without a target", () => {
    const { state } = fromMatchStateRecord(stateRecord);
    expectStateError(() => toMatchStateUpdateData({ ...state, target: null }, config), "INVALID_RECORD");
  });

  it.each<[string, Partial<InningsState>]>([
    ["a striker outside the batting side", { strikerId: "team2-p03" }],
    ["a non-striker outside the batting side", { nonStrikerId: "stranger" }],
    ["a dismissed batter outside the batting side", { dismissedBatterIds: ["team2-p01"] }],
    ["a current bowler outside the bowling side", { currentBowlerId: "team1-p08" }],
    ["a previous bowler outside the bowling side", { previousBowlerId: "stranger" }],
  ])("rejects %s", (_label, overrides) => {
    expectStateError(() => toMatchStateCreateData({ ...firstInnings, ...overrides }, config), "INVALID_RECORD");
  });

  it.each<[string, Partial<InningsState>, { maxLegalBalls: number; maxWickets: number }]>([
    ["runs", { runs: INT4_MAX + 1 }, config],
    ["maxLegalBalls", {}, { maxLegalBalls: INT4_MAX + 1, maxWickets: 10 }],
    ["maxWickets", {}, { maxLegalBalls: 120, maxWickets: INT4_MAX + 1 }],
    ["legalBalls", { legalBalls: INT4_MAX + 1, lastSeq: INT4_MAX + 1 }, { maxLegalBalls: INT4_MAX + 6, maxWickets: 10 }],
  ])("rejects %s outside PostgreSQL INTEGER range", (column, overrides, cfg) => {
    const error = expectStateError(() => toMatchStateCreateData({ ...firstInnings, ...overrides }, cfg), "INVALID_RECORD");
    expect(error.message).toMatch(column === "legalBalls" ? /lastSeq|legalBalls/ : new RegExp(column));
  });

  it("rejects a second-innings target outside PostgreSQL INTEGER range", () => {
    const { state } = fromMatchStateRecord(stateRecord);
    expectStateError(() => toMatchStateCreateData({ ...state, target: INT4_MAX + 1 }, config), "INVALID_RECORD");
  });

  it("accepts values at the INTEGER limit", () => {
    expect(() => toMatchStateCreateData({ ...firstInnings, runs: INT4_MAX }, config)).not.toThrow();
    expect(() => toMatchStateCreateData(firstInnings, { maxLegalBalls: INT4_MAX, maxWickets: 10 })).not.toThrow();
  });
});

describe("dismissal and extra type conversions", () => {
  it.each([
    ["bowled", "BOWLED"],
    ["caught", "CAUGHT"],
    ["lbw", "LBW"],
    ["runOut", "RUN_OUT"],
    ["stumped", "STUMPED"],
    ["hitWicket", "HIT_WICKET"],
  ] as const)("maps %s <-> %s", (wicketType, dismissal) => {
    expect(wicketTypeToDismissal(wicketType)).toBe(dismissal);
    expect(dismissalToWicketType(dismissal)).toBe(wicketType);
  });

  it.each(["RETIRED_HURT", "OTHER"] as const)("rejects the unsupported dismissal %s", (dismissal) => {
    expectStateError(() => dismissalToWicketType(dismissal), "UNSUPPORTED_DISMISSAL");
  });

  it("rejects an unknown wicket type and an unknown dismissal", () => {
    expectStateError(() => wicketTypeToDismissal("obstructing" as never), "UNSUPPORTED_DISMISSAL");
    expectStateError(() => dismissalToWicketType("TIMED_OUT" as never), "UNSUPPORTED_DISMISSAL");
  });

  it.each<[string, Partial<Delivery>, string | null]>([
    ["no extras", {}, null],
    ["wide", { widePenalty: 1 }, "WIDE"],
    ["wide with completed runs", { widePenalty: 1, wideCompletedRuns: 2 }, "WIDE"],
    ["no-ball", { noBallPenalty: 1, runsBat: 4 }, "NO_BALL"],
    ["no-ball with byes", { noBallPenalty: 1, byeRuns: 2 }, "NO_BALL"],
    ["no-ball with leg-byes", { noBallPenalty: 1, legByeRuns: 1 }, "NO_BALL"],
    ["byes", { byeRuns: 4 }, "BYE"],
    ["leg-byes", { legByeRuns: 1 }, "LEG_BYE"],
  ])("derives the summary extra type for %s", (_label, overrides, expected) => {
    expect(deriveExtraType({ ...dot, ...overrides })).toBe(expected);
  });
});

describe("Ball mappers", () => {
  it.each<[string, Partial<Delivery>, Partial<Ball>]>([
    ["dot ball", {}, { batterRuns: 0, extraRuns: 0, totalRuns: 0, isLegal: true, isWicket: false, extraType: null, dismissalType: null }],
    ["six", { runsBat: 6, runsAfter: 18 }, { batterRuns: 6, extraRuns: 0, totalRuns: 6 }],
    ["byes", { byeRuns: 4, runsAfter: 16 }, { batterRuns: 0, extraRuns: 4, totalRuns: 4, extraType: "BYE", isLegal: true }],
    ["leg-byes", { legByeRuns: 2, runsAfter: 14 }, { extraRuns: 2, totalRuns: 2, extraType: "LEG_BYE" }],
    ["wide", { widePenalty: 1, legalBallsAfter: 6, runsAfter: 13 }, { extraRuns: 1, totalRuns: 1, isLegal: false, extraType: "WIDE" }],
    ["wide with 4 completed runs", { widePenalty: 1, wideCompletedRuns: 4, legalBallsAfter: 6, runsAfter: 17 }, { extraRuns: 5, totalRuns: 5, isLegal: false }],
    ["no-ball with bat runs", { noBallPenalty: 1, runsBat: 4, legalBallsAfter: 6, runsAfter: 17 }, { batterRuns: 4, extraRuns: 1, totalRuns: 5, isLegal: false, extraType: "NO_BALL" }],
    ["no-ball with byes", { noBallPenalty: 1, byeRuns: 2, legalBallsAfter: 6, runsAfter: 15 }, { extraRuns: 3, totalRuns: 3, extraType: "NO_BALL" }],
    ["caught", { wicketType: "caught", playerOutId: "team1-p02", nextBatterId: "team1-p03", wicketsAfter: 1 }, { isWicket: true, dismissalType: "CAUGHT", playerOutId: "team1-p02", nextBatterId: "team1-p03" }],
    ["stumped off a wide", { widePenalty: 1, wicketType: "stumped", playerOutId: "team1-p02", nextBatterId: "team1-p03", wicketsAfter: 1, legalBallsAfter: 6, runsAfter: 13 }, { isWicket: true, isLegal: false, dismissalType: "STUMPED", extraType: "WIDE" }],
    ["run-out off a no-ball", { noBallPenalty: 1, runsBat: 1, wicketType: "runOut", playerOutId: "team1-p01", nextBatterId: "team1-p03", wicketsAfter: 1, legalBallsAfter: 6, runsAfter: 14 }, { dismissalType: "RUN_OUT", extraType: "NO_BALL", totalRuns: 2 }],
    ["innings-ending wicket", { wicketType: "bowled", playerOutId: "team1-p02", nextBatterId: null, wicketsAfter: 10 }, { dismissalType: "BOWLED", nextBatterId: null }],
  ])("writes the summary columns of a %s and reads it back losslessly", (_label, overrides, expectedColumns) => {
    const delivery: Delivery = { ...dot, ...overrides };
    const data = toBallCreateData(delivery);
    expect(data).toMatchObject(expectedColumns);
    expect(data).not.toHaveProperty("id");
    expect(data).not.toHaveProperty("createdAt");
    expect(fromBallRecord(ballRecord(delivery))).toEqual(delivery);
  });

  it.each<[string, Partial<Delivery>, number]>([
    ["first ball of an over", { legalBallsAfter: 7 }, 1],
    ["sixth ball of an over", { legalBallsAfter: 12 }, 6],
    ["wide before the first legal ball of an over", { widePenalty: 1, legalBallsAfter: 6 }, 1],
    ["wide after five legal balls", { widePenalty: 1, legalBallsAfter: 5 }, 6],
    ["no-ball after two legal balls", { noBallPenalty: 1, legalBallsAfter: 8 }, 3],
    ["the match's first ball", { legalBallsAfter: 1 }, 1],
  ])("ballInOver for the %s", (_label, overrides, expected) => {
    expect(ballInOver({ ...dot, ...overrides })).toBe(expected);
    expect(toBallCreateData({ ...dot, ...overrides }).ballInOver).toBe(expected);
  });

  it("round-trips every delivery of three simulated loops", () => {
    const match = simulateMatch({ seed: 99, innings: 6 });
    const read = match.deliveries.map((d) => fromBallRecord(ballRecord(d)));
    expect(read).toEqual(match.deliveries);
  });

  it("strips exactly the after-delivery totals for replay", () => {
    const input = toDeliveryInput(dot);
    expect(Object.keys(input).sort()).toEqual(
      Object.keys(dot).filter((k) => !["runsAfter", "wicketsAfter", "legalBallsAfter"].includes(k)).sort(),
    );
    expect(input).toMatchObject({ seq: 10, over: 1, runsBat: 0 });
  });

  it.each<[string, Partial<Ball>, SimulatorStateErrorCode]>([
    ["RETIRED_HURT", { dismissalType: "RETIRED_HURT", isWicket: true, playerOutId: "team1-p02" }, "UNSUPPORTED_DISMISSAL"],
    ["OTHER", { dismissalType: "OTHER", isWicket: true, playerOutId: "team1-p02" }, "UNSUPPORTED_DISMISSAL"],
    ["PENALTY extra type", { extraType: "PENALTY" }, "UNSUPPORTED_EXTRA_TYPE"],
    ["widePenalty 2", { widePenalty: 2 }, "INVALID_RECORD"],
    ["noBallPenalty -1", { noBallPenalty: -1 }, "INVALID_RECORD"],
    ["wrong extraType", { extraType: "BYE" }, "INVALID_RECORD"],
    ["wrong ballInOver", { ballInOver: 2 }, "INVALID_RECORD"],
    ["wrong isLegal", { isLegal: false }, "INVALID_RECORD"],
    ["wrong isWicket", { isWicket: true }, "INVALID_RECORD"],
    ["wrong extraRuns", { extraRuns: 1 }, "INVALID_RECORD"],
    ["wrong totalRuns", { totalRuns: 3 }, "INVALID_RECORD"],
    ["legal ball with no legal balls after it", { legalBallsAfter: 0 }, "INVALID_RECORD"],
  ])("rejects a ball row with %s", (_label, overrides, code) => {
    expectStateError(() => fromBallRecord(ballRecord(dot, overrides)), code);
  });
});
