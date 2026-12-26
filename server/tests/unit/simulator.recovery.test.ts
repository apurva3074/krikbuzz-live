import { describe, expect, it } from "vitest";
import { ScoringError } from "../../src/modules/scoring/scoring.errors.js";
import type { Delivery, InningsState } from "../../src/modules/scoring/scoring.types.js";
import { DEMO_INNINGS_CONFIG } from "../../src/modules/simulator/simulator.config.js";
import { openingInningsState } from "../../src/modules/simulator/simulator.innings.js";
import {
  compareInningsConfig,
  compareInningsState,
  createHistoryVerifier,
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

/**
 * The start-up recovery exactly as it was before the history was verified in
 * pages (the previous recoverMatchState body, unchanged), as the reference
 * the paged verifier must match on every input.
 */
function referenceRecoverMatchState(input: StartupRecoveryInput): StartupRecoveryResult {
  const { persisted, deliveries } = input;
  const configDifferences = compareInningsConfig(persisted.config, config);
  if (configDifferences.length > 0) {
    return {
      status: "failed",
      failure: {
        code: "CONFIG_MISMATCH",
        seq: null,
        message: `persisted config ${configDifferences.map((d) => d.field).join(", ")} differs from DEMO_INNINGS_CONFIG`,
        differences: configDifferences,
      },
    };
  }
  const first = deliveries[0];
  if (first !== undefined && first.seq !== 1) {
    return { status: "failed", failure: { code: "SEQUENCE_GAP", seq: 1, message: `ball 1 is missing (history starts at seq ${first.seq})` } };
  }
  let opening: InningsState;
  try {
    opening = openingInningsState({ matchId: persisted.state.matchId, loopNo: 1, innings: 1, lastSeq: 0, target: null });
  } catch (error) {
    return { status: "failed", failure: { code: "INVALID_START", seq: null, message: "the match's opening state cannot be built", cause: error } };
  }
  const replay = replayHistory({ startSeq: 1, startState: opening, deliveries, config });
  if (!replay.ok) return { status: "failed", failure: replay.failure };
  const differences = compareInningsState(persisted.state, replay.state);
  if (differences.length > 0) {
    return {
      status: "failed",
      failure: {
        code: "STATE_MISMATCH",
        seq: null,
        message: `persisted MatchState differs from the replayed history in ${differences.map((d) => d.field).join(", ")}`,
        differences,
      },
    };
  }
  return { status: "consistent", state: replay.state, config };
}

/** Feeds the history to a verifier in pages of `size`. */
function verifyInPages(input: StartupRecoveryInput, size: number): StartupRecoveryResult {
  const verifier = createHistoryVerifier(input.persisted);
  for (let i = 0; i < input.deliveries.length; i += size) {
    if (!verifier.addPage(input.deliveries.slice(i, i + size))) break;
  }
  return verifier.finish();
}

describe("paged verification (createHistoryVerifier) equals the single-pass recovery", () => {
  const latest = MATCH.deliveries.length;
  const PAGE_SIZES = [1, 2, 3, 7, 50, 120, 500, 1_000];
  const extraBall = (ds: Delivery[]) => [...ds, tamper(ds.at(-1)!, { seq: ds.at(-1)!.seq + 1 })];

  const fixtures: [string, StartupRecoveryInput][] = [
    ["a consistent full history (two loops and a third begun)", startup(latest)],
    ["a consistent history ending exactly at an innings boundary", startup(END_1_1 + 1)],
    ["a consistent history ending at a loop boundary", startup(END_1_2 + 1)],
    ["no balls, opening state", { persisted: { state: OPENING, config }, deliveries: [] }],
    ["no balls, wrong state", { persisted: { state: { ...OPENING, runs: 4 }, config }, deliveries: [] }],
    ["a corrupted earlier innings (REPLAY_REJECTED)", withBalls(startup(latest), tamperAt(20, { strikerId: "team1-p09" }))],
    ["the first ball missing", withBalls(startup(latest), (ds) => ds.slice(1))],
    ["a missing ball in loop 1", withBalls(startup(latest), (ds) => ds.filter((_, i) => i !== 75))],
    ["a missing ball at the innings boundary", withBalls(startup(latest), (ds) => ds.filter((_, i) => i !== END_1_1))],
    ["a missing first ball of loop 2", withBalls(startup(latest), (ds) => ds.filter((_, i) => i !== END_1_2 + 1))],
    ["a missing latest ball", withBalls(startup(latest), (ds) => ds.slice(0, -1))],
    ["a duplicated ball", withBalls(startup(latest), (ds) => [...ds.slice(0, 41), ds[40]!, ...ds.slice(41)])],
    ["a duplicated ball at an innings boundary", withBalls(startup(latest), (ds) => [...ds.slice(0, END_1_1 + 1), ds[END_1_1]!, ...ds.slice(END_1_1 + 1)])],
    ["an extra row beyond lastSeq", withBalls(startup(latest - 1), extraBall)],
    ["wrong runsAfter", withBalls(startup(latest), tamperAt(END_1_1 + 30, { runsAfter: 1 }))],
    ["wrong wicketsAfter", withBalls(startup(latest), tamperAt(END_1_1 + 30, { wicketsAfter: 9 }))],
    ["wrong legalBallsAfter", withBalls(startup(latest), tamperAt(END_1_1 + 30, { legalBallsAfter: 2 }))],
    ["an innings skipped", withBalls(startup(latest), (ds) => ds.map((d, i) => (i > END_1_1 && i <= END_1_2 ? tamper(d, { loopNo: 2, innings: 1 }) : d)))],
    ["an innings that went on after it ended", withBalls(startup(latest), tamperAt(END_1_1 + 1, { innings: 1 }))],
    ["a loop number going backwards", withBalls(startup(latest), tamperAt(END_1_2 + 3, { loopNo: 1 }))],
    ["a wrong over number", withBalls(startup(latest), tamperAt(END_1_2 + 10, { over: 0 }))],
    ["a ball of another match", withBalls(startup(latest), tamperAt(100, { matchId: "m2" }))],
    ["a bowler outside the roster", withBalls(startup(latest), tamperAt(END_1_1 + 1, { bowlerId: "team2-p07" }))],
    ["a persisted config mismatch", { ...startup(latest), persisted: { ...startup(latest).persisted, config: { maxLegalBalls: 90, maxWickets: 10 } } }],
    ["a config mismatch with corrupt history too", { ...withBalls(startup(latest), (ds) => ds.slice(1)), persisted: { state: MATCH.current, config: { maxLegalBalls: 90, maxWickets: 10 } } }],
    ["a wrong persisted runs", withPersisted(startup(latest), { runs: 1 })],
    ["a wrong persisted target", withPersisted(startup(END_1_1 + 10), { target: 1 })],
    ["wrong persisted dismissals", withPersisted(startup(latest), { wickets: 0, dismissedBatterIds: [] })],
    ["a wrong persisted lastSeq", withPersisted(startup(latest), { lastSeq: latest + 5 })],
    ["a persisted state before its transition", withPersisted(startup(END_1_1 + 1), { ...MATCH.before[END_1_1]!, isCompleted: true })],
    ["a persisted matchId of another match", withPersisted(startup(latest), { matchId: "m2" })],
    ["an unusable persisted matchId", withPersisted(startup(latest), { matchId: "" })],
  ];

  it.each(fixtures)("%s: the same result at every page size", (_label, input) => {
    const expected = referenceRecoverMatchState(input);
    expect(recoverMatchState(input)).toEqual(expected);
    for (const size of PAGE_SIZES) expect(verifyInPages(input, size)).toEqual(expected);
  });

  it("covers both outcomes and every failure code among the fixtures", () => {
    const codes = new Set(fixtures.map(([, input]) => {
      const result = referenceRecoverMatchState(input);
      return result.status === "failed" ? result.failure.code : "consistent";
    }));
    for (const code of ["consistent", "CONFIG_MISMATCH", "SEQUENCE_GAP", "STATE_MISMATCH", "REPLAY_REJECTED", "DELIVERY_TOTALS_MISMATCH", "MATCH_ID_MISMATCH", "ROSTER_MISMATCH", "INVALID_START"]) {
      expect(codes).toContain(code);
    }
  });

  it("keeps no page: changing a page after it was added does not change the result", () => {
    const input = startup(latest);
    const verifier = createHistoryVerifier(input.persisted);
    for (let i = 0; i < input.deliveries.length; i += 100) {
      const page = input.deliveries.slice(i, i + 100).map((d) => ({ ...d }));
      expect(verifier.addPage(page)).toBe(true);
      for (const d of page) Object.assign(d, { runsAfter: -1, seq: -1 }); // only the running state may be kept
      page.length = 0;
    }
    expect(verifier.finish()).toEqual(referenceRecoverMatchState(input));
    expect(verifier.ballsReplayed).toBe(latest);
  });

  it("refuses further pages once failed, and ignores empty pages", () => {
    const input = withBalls(startup(latest), tamperAt(50, { runsAfter: 999 }));
    const verifier = createHistoryVerifier(input.persisted);
    expect(verifier.addPage([])).toBe(true);
    expect(verifier.addPage(input.deliveries.slice(0, 40))).toBe(true);
    expect(verifier.addPage([])).toBe(true);
    expect(verifier.addPage(input.deliveries.slice(40, 80))).toBe(false); // ball 51 is wrong
    expect(verifier.ballsReplayed).toBe(50);
    expect(verifier.addPage(input.deliveries.slice(80))).toBe(false);
    expect(verifier.ballsReplayed).toBe(50); // nothing more replayed
    expect(verifier.finish()).toEqual(referenceRecoverMatchState(input));
  });

  it("does not re-validate a continuation page's start state, exactly like the single pass", () => {
    // Every page boundary inside a valid history is accepted (none reports INVALID_START).
    const input = startup(latest);
    for (const size of [1, 13]) expect(verifyInPages(input, size)).toEqual({ status: "consistent", state: MATCH.current, config });
  });
});
