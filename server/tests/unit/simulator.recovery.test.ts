import { describe, expect, it } from "vitest";
import { ScoringError } from "../../src/modules/scoring/scoring.errors.js";
import type { Delivery, InningsState } from "../../src/modules/scoring/scoring.types.js";
import { DEMO_INNINGS_CONFIG } from "../../src/modules/simulator/simulator.config.js";
import { openingInningsState } from "../../src/modules/simulator/simulator.innings.js";
import {
  compareInningsState,
  recoverMatchState,
  replayHistory,
  type RecoveryFailureCode,
  type StartupRecoveryInput,
  type StartupRecoveryResult,
} from "../../src/modules/simulator/simulator.recovery.js";
import { deepFreeze, simulateMatch, type SimulatedMatch } from "../support/simulated-match.js";

const config = DEMO_INNINGS_CONFIG;
// Two full loops and the first innings of a third, played once and shared (read-only).
const MATCH = simulateMatch({ seed: 2026, innings: 5 });
const [END_1_1, END_1_2, END_2_1, END_2_2] = MATCH.inningsEnds as [number, number, number, number, number];
const OPENING = openingInningsState({ matchId: "m1", loopNo: 1, innings: 1, lastSeq: 0, target: null });

/** The match as it stood after `count` deliveries. */
function prefix(count: number): SimulatedMatch {
  const deliveries = MATCH.deliveries.slice(0, count);
  const current = count < MATCH.deliveries.length ? MATCH.before[count]! : MATCH.current;
  return { deliveries, before: MATCH.before.slice(0, count), current, inningsEnds: MATCH.inningsEnds.filter((i) => i < count) };
}

/** Start-up input: the full history after `count` deliveries and its true state. */
function startup(count: number): StartupRecoveryInput {
  const match = prefix(count);
  return { persisted: { state: match.current, config: { ...config } }, deliveries: match.deliveries };
}

/** The same history with some balls replaced. */
function withBalls(input: StartupRecoveryInput, edit: (ds: Delivery[]) => Delivery[]): StartupRecoveryInput {
  return { ...input, deliveries: edit([...input.deliveries]) };
}

function withPersisted(input: StartupRecoveryInput, overrides: Partial<InningsState>): StartupRecoveryInput {
  return { ...input, persisted: { ...input.persisted, state: { ...input.persisted.state, ...overrides } } };
}

const tamper = (d: Delivery, overrides: Partial<Delivery>): Delivery => ({ ...d, ...overrides });
const tamperAt = (index: number, overrides: Partial<Delivery>) => (ds: Delivery[]) =>
  ds.map((d, i) => (i === index ? tamper(d, overrides) : d));

/** Asserts a failure with `code`, and that no state is offered with it. */
function expectFailed(result: StartupRecoveryResult, code: RecoveryFailureCode) {
  expect(result.status).toBe("failed");
  expect(result).not.toHaveProperty("state");
  expect(result).not.toHaveProperty("config");
  if (result.status !== "failed") throw new Error("unreachable");
  expect(result.failure.code).toBe(code);
  return result.failure;
}

describe("the shared simulated match", () => {
  it("covers two complete loops and continues into a third", () => {
    expect(MATCH.inningsEnds).toHaveLength(5);
    expect(MATCH.current).toMatchObject({ loopNo: 3, innings: 2 });
  });
});

describe("replayHistory (lower-level helper)", () => {
  it("replays the full history from seq 1 across innings and loops", () => {
    const result = replayHistory({ startSeq: 1, startState: OPENING, deliveries: MATCH.deliveries, config });
    expect(result).toMatchObject({ ok: true, state: MATCH.current, deliveries: MATCH.deliveries });
    expect(result.completedInnings).toHaveLength(5);
  });

  it.each([
    ["mid-innings", 300],
    ["at the opening of loop 2", END_1_2 + 1],
    ["at the opening of a second innings", END_2_1 + 1],
  ])("starts from a checkpoint %s without needing seq 1", (_label, index) => {
    const result = replayHistory({
      startSeq: index + 1,
      startState: MATCH.before[index]!,
      deliveries: MATCH.deliveries.slice(index),
      config,
    });
    expect(result.ok).toBe(true);
    expect(result.state).toEqual(MATCH.current);
  });

  it("returns the start state for no deliveries", () => {
    const start = MATCH.before[40]!;
    expect(replayHistory({ startSeq: 41, startState: start, deliveries: [], config })).toEqual({
      ok: true,
      state: start,
      deliveries: [],
      completedInnings: [],
    });
  });

  it.each<[string, () => Parameters<typeof replayHistory>[0]]>([
    ["a startSeq that does not follow the state", () => ({ startSeq: 42, startState: MATCH.before[40]!, deliveries: [], config })],
    ["a completed start state", () => ({ startSeq: 41, startState: { ...MATCH.before[40]!, isCompleted: true }, deliveries: [], config })],
    ["a start state the engine rejects", () => ({ startSeq: 41, startState: { ...MATCH.before[40]!, runs: -1 }, deliveries: [], config })],
    ["a start state in innings 3", () => ({ startSeq: 41, startState: { ...MATCH.before[40]!, innings: 3 }, deliveries: [], config })],
  ])("rejects %s as INVALID_START", (_label, makeInput) => {
    const result = replayHistory(makeInput());
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.failure.code).toBe("INVALID_START");
  });

  it("stops at the first bad ball and returns the last good state", () => {
    const result = replayHistory({ startSeq: 1, startState: OPENING, deliveries: tamperAt(30, { runsAfter: 999 })(MATCH.deliveries), config });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.failure).toMatchObject({ code: "DELIVERY_TOTALS_MISMATCH", seq: 31 });
    expect(result.state).toEqual(MATCH.before[30]);
    expect(result.deliveries).toEqual(MATCH.deliveries.slice(0, 30));
  });

  it("does not mutate its inputs", () => {
    const deliveries = deepFreeze(structuredClone(MATCH.deliveries.slice(0, 200)));
    const start = deepFreeze(structuredClone(OPENING));
    expect(replayHistory({ startSeq: 1, startState: start, deliveries, config: deepFreeze({ ...config }) }).ok).toBe(true);
  });
});

describe("recoverMatchState: a valid full history is consistent", () => {
  it.each([
    ["a match with no balls", 0],
    ["the first ball of the match", 1],
    ["mid first innings", 50],
    ["right after the first innings ended", END_1_1 + 1],
    ["mid second innings", END_1_1 + 40],
    ["right after a loop ended", END_1_2 + 1],
    ["mid first innings of loop 2", END_1_2 + 25],
    ["mid second innings of loop 2", END_2_1 + 10],
    ["right after loop 2 ended", END_2_2 + 1],
    ["the latest ball", MATCH.deliveries.length],
  ])("accepts %s", (_label, count) => {
    expect(recoverMatchState(startup(count))).toEqual({ status: "consistent", state: prefix(count).current, config });
  });

  it("accepts no balls only when the persisted state is the opening state", () => {
    expect(recoverMatchState({ persisted: { state: OPENING, config }, deliveries: [] }).status).toBe("consistent");
    const failure = expectFailed(
      recoverMatchState({ persisted: { state: { ...OPENING, runs: 4 }, config }, deliveries: [] }),
      "STATE_MISMATCH",
    );
    expect(failure.differences).toEqual([{ field: "runs", persisted: 4, expected: 0 }]);
  });

  it("does not mutate its inputs", () => {
    const input = deepFreeze(structuredClone(startup(END_2_1 + 40)));
    expect(recoverMatchState(input).status).toBe("consistent");
  });
});

describe("recoverMatchState: corrupted history anywhere fails", () => {
  const latest = MATCH.deliveries.length;

  it("detects a corrupted earlier completed innings even when the latest innings is correct", () => {
    // Loop 1, innings 1 is long finished; the latest innings' balls are untouched.
    const failure = expectFailed(recoverMatchState(withBalls(startup(latest), tamperAt(20, { strikerId: "team1-p09" }))), "REPLAY_REJECTED");
    expect(failure.seq).toBe(21);
    expect(failure.cause).toBeInstanceOf(ScoringError);
  });

  it.each([
    ["the first ball (seq 1)", 0],
    ["a ball in loop 1", 75],
    ["the ball that ended the first innings", END_1_1],
    ["the first ball of loop 2", END_1_2 + 1],
    ["a ball in loop 2's second innings", END_2_1 + 15],
  ])("detects a missing ball: %s", (_label, index) => {
    const failure = expectFailed(
      recoverMatchState(withBalls(startup(latest), (ds) => ds.filter((_, i) => i !== index))),
      "SEQUENCE_GAP",
    );
    expect(failure.seq).toBe(index + 1);
  });

  it("detects a missing latest ball as a state mismatch (lastSeq and more)", () => {
    const failure = expectFailed(recoverMatchState(withBalls(startup(latest), (ds) => ds.slice(0, -1))), "STATE_MISMATCH");
    expect(failure.differences?.map((d) => d.field)).toContain("lastSeq");
  });

  it.each([
    ["in loop 1", 40],
    ["at an innings boundary", END_1_1],
    ["in loop 2", END_2_1 + 5],
  ])("detects a duplicated ball %s", (_label, index) => {
    const failure = expectFailed(
      recoverMatchState(withBalls(startup(latest), (ds) => [...ds.slice(0, index + 1), ds[index]!, ...ds.slice(index + 1)])),
      "SEQUENCE_GAP",
    );
    expect(failure.seq).toBe(index + 2);
  });

  it.each([
    ["runsAfter", { runsAfter: 1 }],
    ["wicketsAfter", { wicketsAfter: 9 }],
    ["legalBallsAfter", { legalBallsAfter: 2 }],
  ] as const)("detects a corrupted historical %s", (_label, overrides) => {
    const index = END_1_1 + 30; // loop 1, second innings
    const failure = expectFailed(recoverMatchState(withBalls(startup(latest), tamperAt(index, overrides))), "DELIVERY_TOTALS_MISMATCH");
    expect(failure.seq).toBe(index + 1);
  });

  it.each<[string, (ds: Delivery[]) => Delivery[]]>([
    // Loop 1's second innings recorded as if loop 2 had already started.
    ["an innings skipped", (ds) => ds.map((d, i) => (i > END_1_1 && i <= END_1_2 ? tamper(d, { loopNo: 2, innings: 1 }) : d))],
    // Balls after the first innings ended still recorded as the first innings.
    ["an innings that went on after it ended", tamperAt(END_1_1 + 1, { innings: 1 })],
    // The second innings recorded as finishing early: loop 2 starts too soon.
    ["an innings that ended too early", (ds) => ds.map((d, i) => (i > END_1_1 + 5 && i <= END_1_2 ? tamper(d, { loopNo: 2, innings: 1 }) : d))],
    ["a loop number that goes backwards", tamperAt(END_1_2 + 3, { loopNo: 1 })],
    ["a wrong over number", tamperAt(END_1_2 + 10, { over: 0 })],
  ])("detects an invalid historical transition or metadata: %s", (_label, edit) => {
    const result = recoverMatchState(withBalls(startup(latest), edit));
    expect(result.status).toBe("failed");
    expect(result).not.toHaveProperty("state");
    if (result.status === "failed") expect(["REPLAY_REJECTED", "ROSTER_MISMATCH"]).toContain(result.failure.code);
  });

  it("detects a ball of another match", () => {
    expectFailed(recoverMatchState(withBalls(startup(latest), tamperAt(100, { matchId: "m2" }))), "MATCH_ID_MISMATCH");
  });

  it("detects a bowler outside the roster in an earlier loop", () => {
    expectFailed(recoverMatchState(withBalls(startup(latest), tamperAt(END_1_1 + 1, { bowlerId: "team2-p07" }))), "ROSTER_MISMATCH");
  });
});

describe("recoverMatchState: second-innings targets", () => {
  it("derives every second innings' target from the replayed first-innings total + 1, in every loop", () => {
    const replay = replayHistory({ startSeq: 1, startState: OPENING, deliveries: MATCH.deliveries, config });
    expect(replay.ok).toBe(true);
    const [i11, i12, i21, i22, i31] = replay.completedInnings as [InningsState, InningsState, InningsState, InningsState, InningsState];
    expect([i11.innings, i12.innings, i21.innings, i22.innings, i31.innings]).toEqual([1, 2, 1, 2, 1]);
    expect(i12.target).toBe(i11.runs + 1);
    expect(i22.target).toBe(i21.runs + 1);
    expect(i11.runs).toBe(MATCH.deliveries[END_1_1]!.runsAfter);
    expect(i21.runs).toBe(MATCH.deliveries[END_2_1]!.runsAfter);
    expect(MATCH.current.target).toBe(i31.runs + 1);
  });

  it("detects a first-innings total that is consistent within its innings but implies a different target", () => {
    // Find a loop whose chase reached its target, then lower that loop's
    // first-innings total by turning one six into a dot (and fixing that
    // innings' running totals so it replays cleanly on its own).
    let found: { match: SimulatedMatch; sixIndex: number; firstEnd: number; secondEnd: number } | undefined;
    for (let seed = 1; seed <= 200 && found === undefined; seed += 1) {
      const match = simulateMatch({ seed, innings: 2 });
      const [firstEnd, secondEnd] = match.inningsEnds as [number, number];
      const chased = match.deliveries[secondEnd]!.runsAfter >= match.deliveries[firstEnd]!.runsAfter + 1;
      const sixIndex = match.deliveries.findIndex(
        (d, i) => i <= firstEnd && d.runsBat === 6 && d.widePenalty === 0 && d.noBallPenalty === 0 && d.wicketType === null,
      );
      // The chase must pass the lowered target before its last ball.
      const passesEarly = match.deliveries.some(
        (d, i) => i > firstEnd && i < secondEnd && d.runsAfter >= match.deliveries[firstEnd]!.runsAfter + 1 - 6,
      );
      if (chased && sixIndex >= 0 && passesEarly) found = { match, sixIndex, firstEnd, secondEnd };
    }
    expect(found).toBeDefined();
    const { match, sixIndex, firstEnd } = found!;
    const deliveries = match.deliveries.map((d, i) => {
      if (i === sixIndex) return tamper(d, { runsBat: 0, runsAfter: d.runsAfter - 6 });
      if (i > sixIndex && i <= firstEnd) return tamper(d, { runsAfter: d.runsAfter - 6 });
      return d;
    });
    const result = recoverMatchState({ persisted: { state: match.current, config }, deliveries });
    expect(result.status).toBe("failed");
    if (result.status !== "failed") return;
    // The replayed chase ends at the lowered target; the next stored ball
    // still belongs to the second innings and is rejected.
    expect(result.failure.seq).not.toBeNull();
    expect(result.failure.seq!).toBeGreaterThan(firstEnd + 1);
    expect(["REPLAY_REJECTED", "ROSTER_MISMATCH"]).toContain(result.failure.code);
  });
});

describe("recoverMatchState: configuration must be DEMO_INNINGS_CONFIG", () => {
  it.each([
    ["maxLegalBalls", { maxLegalBalls: 90, maxWickets: 10 }],
    ["maxWickets", { maxLegalBalls: 120, maxWickets: 9 }],
    ["both fields", { maxLegalBalls: 60, maxWickets: 5 }],
  ])("fails with CONFIG_MISMATCH when %s differs, even for a valid history", (_label, persistedConfig) => {
    const input = startup(END_2_1 + 10);
    const failure = expectFailed(recoverMatchState({ ...input, persisted: { ...input.persisted, config: persistedConfig } }), "CONFIG_MISMATCH");
    expect(failure.differences).toEqual(
      (["maxLegalBalls", "maxWickets"] as const)
        .filter((f) => persistedConfig[f] !== config[f])
        .map((f) => ({ field: `config.${f}`, persisted: persistedConfig[f], expected: config[f] })),
    );
  });

  it("fails with CONFIG_MISMATCH for a match with no balls", () => {
    expectFailed(recoverMatchState({ persisted: { state: OPENING, config: { maxLegalBalls: 120, maxWickets: 8 } }, deliveries: [] }), "CONFIG_MISMATCH");
  });

  it("cannot be bypassed by a caller-supplied expected config", () => {
    const input = startup(50);
    const custom = { maxLegalBalls: 60, maxWickets: 10 };
    const result = recoverMatchState({
      ...input,
      persisted: { ...input.persisted, config: custom },
      // @ts-expect-error -- recovery has no expectedConfig option
      expectedConfig: custom,
    });
    expectFailed(result, "CONFIG_MISMATCH");
  });

  it("checks the config before replaying (corrupt history still reports the config)", () => {
    const input = withBalls(startup(100), tamperAt(10, { runsAfter: 999 }));
    expectFailed(recoverMatchState({ ...input, persisted: { ...input.persisted, config: { maxLegalBalls: 90, maxWickets: 10 } } }), "CONFIG_MISMATCH");
  });
});

describe("recoverMatchState: any MatchState mismatch fails, nothing is replaced", () => {
  const count = END_2_1 + 60; // mid second innings of loop 2, with wickets down
  const truth = prefix(count).current;

  it("has a useful state to tamper with", () => {
    expect(truth).toMatchObject({ loopNo: 2, innings: 2 });
    expect(truth.wickets).toBeGreaterThanOrEqual(2);
    expect(truth.currentBowlerId).not.toBeNull();
  });

  it.each<[keyof InningsState, Partial<InningsState>]>([
    ["loopNo", { loopNo: truth.loopNo + 1 }],
    ["innings", { innings: 1 }],
    ["runs", { runs: truth.runs + 4 }],
    ["wickets", { wickets: truth.wickets - 1 }],
    ["legalBalls", { legalBalls: truth.legalBalls + 1 }],
    ["strikerId", { strikerId: truth.nonStrikerId }],
    ["nonStrikerId", { nonStrikerId: "someone-else" }],
    ["currentBowlerId", { currentBowlerId: null }],
    ["previousBowlerId", { previousBowlerId: "another-bowler" }],
    ["lastSeq", { lastSeq: truth.lastSeq - 1 }],
    ["dismissedBatterIds", { dismissedBatterIds: [...truth.dismissedBatterIds].reverse() }],
    ["isCompleted", { isCompleted: true }],
    ["target", { target: (truth.target ?? 0) + 1 }],
  ])("fails with STATE_MISMATCH when %s differs", (field, overrides) => {
    const input = withPersisted(startup(count), overrides);
    const failure = expectFailed(recoverMatchState(input), "STATE_MISMATCH");
    expect(failure.differences).toEqual([{ field, persisted: input.persisted.state[field], expected: truth[field] }]);
  });

  it("reports every differing field at once", () => {
    const failure = expectFailed(
      recoverMatchState(withPersisted(startup(count), { runs: 1, wickets: 0, dismissedBatterIds: [] })),
      "STATE_MISMATCH",
    );
    expect(failure.differences?.map((d) => d.field)).toEqual(["runs", "wickets", "dismissedBatterIds"]);
  });

  it("fails for a state persisted before a transition it should include", () => {
    const input = { ...startup(END_1_2 + 1), persisted: { state: prefix(END_1_2).current, config } };
    expectFailed(recoverMatchState(input), "STATE_MISMATCH");
  });

  it("fails when the persisted matchId does not own the balls", () => {
    expectFailed(recoverMatchState(withPersisted(startup(count), { matchId: "m2" })), "MATCH_ID_MISMATCH");
  });

  it("fails without throwing for an unusable persisted matchId", () => {
    expectFailed(recoverMatchState(withPersisted(startup(count), { matchId: "" })), "INVALID_START");
  });

  it("only a consistent result carries a state, and it equals the persisted one", () => {
    const result = recoverMatchState(startup(count));
    expect(result).toEqual({ status: "consistent", state: truth, config });
  });

  it("compareInningsState lists nothing for equal states", () => {
    expect(compareInningsState(truth, structuredClone(truth))).toEqual([]);
  });
});
