import { describe, expect, it } from "vitest";
import { ZodError } from "zod";
import type { Ball } from "../../src/generated/prisma/client.js";
import {
  type BallEvent,
  ballEventSchema,
  InvalidSnapshotError,
  readyMessageSchema,
  resumedMessageSchema,
  toBallEvent,
  toReadyMessage,
  toResumedMessage,
} from "../../src/modules/realtime/realtime.messages.js";
import type { Delivery } from "../../src/modules/scoring/scoring.types.js";
import { DEMO_INNINGS_CONFIG } from "../../src/modules/simulator/simulator.config.js";
import { openingInningsState } from "../../src/modules/simulator/simulator.innings.js";
import { fromBallRecord, toBallCreateData } from "../../src/modules/simulator/simulator.mappers.js";
import type { MatchSnapshot } from "../../src/modules/simulator/simulator.repository.js";
import { simulateMatch } from "../support/simulated-match.js";

// Two complete innings and the start of a new loop: every kind of delivery.
const MATCH = simulateMatch({ matchId: "demo", seed: 31, innings: 3 });

const BALL_EVENT_KEYS = [
  "ballInOver", "bowlerId", "bowlerName", "byeRuns", "extraRuns", "extraType", "innings", "isLegal", "isWicket", "legByeRuns",
  "legalBallsAfter", "loopNo", "matchId", "nextBatterId", "noBallPenalty", "nonStrikerId", "nonStrikerName", "over", "playerOutId",
  "playerOutName", "runsAfter", "runsBat", "seq", "strikerId", "strikerName", "totalRuns", "type", "wicketType", "wicketsAfter",
  "wideCompletedRuns", "widePenalty",
];

/** Names for the simulated match's player ids ("team1-p03" -> "Player team1-p03"). */
const NAMES = { nameOf: (id: string) => `Player ${id}` };

/** A stored Ball row for the delivery, as Prisma returns it. */
function storedRow(d: Delivery): Ball {
  return { id: "4a4f6d0e-0000-4000-8000-000000000000", createdAt: new Date("2026-12-25T10:00:00Z"), ...toBallCreateData(d) };
}

function snapshotAfter(count: number, overrides: Partial<MatchSnapshot> = {}): MatchSnapshot {
  const state = count < MATCH.deliveries.length ? MATCH.before[count]! : MATCH.current;
  return {
    match: { id: "demo", name: "Krikbuzz Live Demo Match", status: "LIVE" },
    state,
    config: { ...DEMO_INNINGS_CONFIG },
    lastSeq: state.lastSeq,
    ...overrides,
  };
}

const find = (predicate: (d: Delivery) => boolean): Delivery => {
  const found = MATCH.deliveries.find(predicate);
  if (!found) throw new Error("the simulated match lacks a delivery of this kind");
  return found;
};

describe("ball event", () => {
  it("serializes every delivery of the simulated match into a valid event", () => {
    for (const delivery of MATCH.deliveries) {
      const event = toBallEvent(delivery);
      expect(ballEventSchema.safeParse(event).success).toBe(true);
      expect(Object.keys(event).sort()).toEqual(BALL_EVENT_KEYS);
    }
  });

  it("copies the delivery's fields unchanged and the stored row's summary columns", () => {
    for (const delivery of MATCH.deliveries) {
      const row = storedRow(delivery);
      const event = toBallEvent(fromBallRecord(row)); // as the broadcaster will: row -> Delivery -> event
      const { type, ballInOver, extraRuns, totalRuns, extraType, isLegal, isWicket, strikerName, nonStrikerName, bowlerName, playerOutName, ...deliveryFields } =
        event;
      expect([strikerName, nonStrikerName, bowlerName, playerOutName]).toEqual([null, null, null, null]); // no names given
      expect(type).toBe("ball");
      expect(deliveryFields).toEqual(delivery);
      expect({ ballInOver, extraRuns, totalRuns, extraType, isLegal, isWicket }).toEqual({
        ballInOver: row.ballInOver,
        extraRuns: row.extraRuns,
        totalRuns: row.totalRuns,
        extraType: row.extraType,
        isLegal: row.isLegal,
        isWicket: row.isWicket,
      });
    }
  });

  it("adds striker, non-striker and bowler names next to the unchanged ids", () => {
    const delivery = MATCH.deliveries[3]!;
    const event = toBallEvent(delivery, NAMES);
    expect(event).toMatchObject({
      strikerId: delivery.strikerId,
      strikerName: `Player ${delivery.strikerId}`,
      nonStrikerId: delivery.nonStrikerId,
      nonStrikerName: `Player ${delivery.nonStrikerId}`,
      bowlerId: delivery.bowlerId,
      bowlerName: `Player ${delivery.bowlerId}`,
    });
    expect(ballEventSchema.safeParse(event).success).toBe(true);
  });

  it("names the dismissed player on a wicket, and only on a wicket", () => {
    const wicket = MATCH.deliveries.find((d) => d.wicketType !== null)!;
    expect(toBallEvent(wicket, NAMES)).toMatchObject({ playerOutId: wicket.playerOutId, playerOutName: `Player ${wicket.playerOutId}` });
    const noWicket = MATCH.deliveries.find((d) => d.wicketType === null)!;
    expect(toBallEvent(noWicket, NAMES)).toMatchObject({ playerOutId: null, playerOutName: null });
  });

  it("keeps the name fields, as null, for unknown players", () => {
    const event = toBallEvent(MATCH.deliveries.find((d) => d.wicketType !== null)!, { nameOf: () => null });
    expect([event.strikerName, event.nonStrikerName, event.bowlerName, event.playerOutName]).toEqual([null, null, null, null]);
    expect(ballEventSchema.safeParse(event).success).toBe(true);
  });

  it("rejects a dismissed-player name without a dismissed player", () => {
    const event = toBallEvent(MATCH.deliveries.find((d) => d.wicketType === null)!);
    expect(ballEventSchema.safeParse({ ...event, playerOutName: "Someone" }).success).toBe(false);
  });

  it("never exposes database ids, timestamps or the database spellings of fields", () => {
    const event = toBallEvent(MATCH.deliveries[0]!) as Record<string, unknown>;
    for (const internal of ["id", "createdAt", "updatedAt", "batterRuns", "dismissalType"]) {
      expect(event).not.toHaveProperty(internal);
    }
  });

  it("round-trips through JSON", () => {
    const event = toBallEvent(MATCH.deliveries[5]!);
    expect(ballEventSchema.parse(JSON.parse(JSON.stringify(event)))).toEqual(event);
  });

  it("serializes extras and dismissals with their persisted meaning", () => {
    const wide = toBallEvent(find((d) => d.widePenalty === 1 && d.wicketType === null));
    expect(wide).toMatchObject({ widePenalty: 1, extraType: "WIDE", isLegal: false, extraRuns: 1 + wide.wideCompletedRuns });

    const noBall = toBallEvent(find((d) => d.noBallPenalty === 1));
    expect(noBall).toMatchObject({ noBallPenalty: 1, extraType: "NO_BALL", isLegal: false });

    const wicket = toBallEvent(find((d) => d.wicketType !== null && d.nextBatterId !== null));
    expect(wicket.isWicket).toBe(true);
    expect([wicket.strikerId, wicket.nonStrikerId]).toContain(wicket.playerOutId);

    // A wicket that ends its innings has no incoming batter: find a match with one.
    let inningsEnding: Delivery | undefined;
    for (let seed = 1; seed <= 100 && inningsEnding === undefined; seed += 1) {
      inningsEnding = simulateMatch({ matchId: "demo", seed, innings: 4 }).deliveries.find(
        (d) => d.wicketType !== null && d.nextBatterId === null,
      );
    }
    const lastWicketOfInnings = toBallEvent(inningsEnding!);
    expect(lastWicketOfInnings).toMatchObject({ isWicket: true, nextBatterId: null });
  });

  it("keeps innings and loop positions and an increasing seq", () => {
    const events = MATCH.deliveries.map((d) => toBallEvent(d));
    expect(events.map((e) => e.seq)).toEqual(events.map((_, i) => i + 1));
    expect(new Set(events.map((e) => `${e.loopNo}.${e.innings}`))).toEqual(new Set(["1.1", "1.2", "2.1"]));
    expect(events.every((e) => e.ballInOver >= 1 && e.ballInOver <= 6 && e.over >= 0)).toBe(true);
  });

  describe("validation", () => {
    const valid = toBallEvent(find((d) => d.runsBat === 4));
    const without = (key: keyof BallEvent) => {
      const copy: Record<string, unknown> = { ...valid };
      delete copy[key];
      return copy;
    };

    it.each(BALL_EVENT_KEYS)("requires %s", (key) => {
      expect(ballEventSchema.safeParse(without(key as keyof BallEvent)).success).toBe(false);
    });

    it.each<[string, Record<string, unknown>]>([
      ["another type", { type: "ready" }],
      ["seq 0", { seq: 0 }],
      ["a fractional seq", { seq: 1.5 }],
      ["a string seq", { seq: "12" }],
      ["seq above INT4", { seq: 2 ** 31 }],
      ["loop 0", { loopNo: 0 }],
      ["innings 3", { innings: 3 }],
      ["a negative over", { over: -1 }],
      ["ballInOver 7", { ballInOver: 7 }],
      ["an empty batter id", { strikerId: "" }],
      ["negative runs", { runsBat: -4 }],
      ["widePenalty 2", { widePenalty: 2 }],
      ["an unknown wicket type", { wicketType: "obstructing" }],
      ["the database dismissal spelling", { wicketType: "RUN_OUT" }],
      ["extra type PENALTY", { extraType: "PENALTY" }],
      ["a database id", { id: "4a4f6d0e-0000-4000-8000-000000000000" }],
      ["a timestamp", { createdAt: "2026-12-25T10:00:00Z" }],
      ["an unknown field", { commentary: "great shot" }],
      ["totals that do not add up", { totalRuns: 5 }],
      ["a wicket flag without a wicket", { isWicket: true }],
      ["a player out without a wicket", { playerOutId: valid.strikerId }],
      ["a wrong extra type", { extraType: "BYE" }],
      ["a ballInOver that contradicts legalBallsAfter", { ballInOver: ((valid.ballInOver % 6) + 1) }],
    ])("rejects %s", (_label, overrides) => {
      expect(ballEventSchema.safeParse({ ...valid, ...overrides }).success).toBe(false);
    });

    it("throws from toBallEvent instead of emitting an invalid event", () => {
      const broken = { ...find((d) => d.runsBat === 4), matchId: "" };
      expect(() => toBallEvent(broken)).toThrow(ZodError);
    });
  });
});

describe("ready message", () => {
  it("is built from the persisted snapshot, with its cursor", () => {
    const snapshot = snapshotAfter(140);
    const message = toReadyMessage(snapshot);
    expect(readyMessageSchema.safeParse(message).success).toBe(true);
    const s = snapshot.state;
    expect(message).toEqual({
      type: "ready",
      matchId: "demo",
      lastSeq: s.lastSeq,
      match: { name: "Krikbuzz Live Demo Match", status: "LIVE" },
      state: {
        loopNo: s.loopNo,
        innings: s.innings,
        runs: s.runs,
        wickets: s.wickets,
        legalBalls: s.legalBalls,
        strikerId: s.strikerId,
        nonStrikerId: s.nonStrikerId,
        currentBowlerId: s.currentBowlerId,
        previousBowlerId: s.previousBowlerId,
        dismissedBatterIds: s.dismissedBatterIds,
        target: s.target,
      },
      config: { maxLegalBalls: 120, maxWickets: 10 },
    });
  });

  it("uses the snapshot's lastSeq, which is the seq of the latest delivery the state includes", () => {
    for (const count of [1, 60, MATCH.inningsEnds[0]! + 1, MATCH.deliveries.length]) {
      const message = toReadyMessage(snapshotAfter(count));
      expect(message.lastSeq).toBe(count);
      expect(message.lastSeq).toBe(MATCH.deliveries[count - 1]!.seq);
    }
  });

  it("describes a match with no balls yet: lastSeq 0 and the opening state", () => {
    const opening = openingInningsState({ matchId: "demo", loopNo: 1, innings: 1, lastSeq: 0, target: null });
    const message = toReadyMessage({
      match: { id: "demo", name: "Demo", status: "UPCOMING" },
      state: opening,
      config: { ...DEMO_INNINGS_CONFIG },
      lastSeq: 0,
    });
    expect(message).toMatchObject({
      lastSeq: 0,
      match: { status: "UPCOMING" },
      state: { runs: 0, wickets: 0, legalBalls: 0, currentBowlerId: null, previousBowlerId: null, dismissedBatterIds: [], target: null },
    });
  });

  it("carries the target only in a second innings", () => {
    const second = toReadyMessage(snapshotAfter(MATCH.inningsEnds[0]! + 10));
    expect(second.state.innings).toBe(2);
    expect(second.state.target).toBe(MATCH.deliveries[MATCH.inningsEnds[0]!]!.runsAfter + 1);
    expect(toReadyMessage(snapshotAfter(10)).state.target).toBeNull();
  });

  it("never exposes internal state or database fields", () => {
    const message = toReadyMessage(snapshotAfter(30)) as unknown as Record<string, Record<string, unknown>>;
    for (const internal of ["isCompleted", "updatedAt", "matchId", "lastSeq"]) {
      expect(message.state).not.toHaveProperty(internal);
    }
    for (const internal of ["id", "createdAt", "updatedAt"]) expect(message.match).not.toHaveProperty(internal);
    expect(Object.keys(message).sort()).toEqual(["config", "lastSeq", "match", "matchId", "state", "type"]);
  });

  it.each<[string, Partial<MatchSnapshot>]>([
    ["a cursor that does not match the state", { lastSeq: 29 }],
    ["a match id that does not match the state", { match: { id: "other", name: "X", status: "LIVE" } }],
    ["a completed innings", { state: { ...snapshotAfter(30).state, isCompleted: true } }],
  ])("refuses %s", (_label, overrides) => {
    expect(() => toReadyMessage(snapshotAfter(30, overrides))).toThrow(InvalidSnapshotError);
  });

  describe("validation", () => {
    const valid = toReadyMessage(snapshotAfter(MATCH.inningsEnds[0]! + 20));
    const withState = (overrides: Record<string, unknown>) => ({ ...valid, state: { ...valid.state, ...overrides } });

    it.each<[string, unknown]>([
      ["another type", { ...valid, type: "ball" }],
      ["a negative lastSeq", { ...valid, lastSeq: -1 }],
      ["a lastSeq below legalBalls", { ...valid, lastSeq: valid.state.legalBalls - 1 }],
      ["an unknown status", { ...valid, match: { ...valid.match, status: "PAUSED" } }],
      ["a database id on the match", { ...valid, match: { ...valid.match, id: "demo" } }],
      ["isCompleted in the state", withState({ isCompleted: false })],
      ["a dismissed list that does not match wickets", withState({ dismissedBatterIds: [...valid.state.dismissedBatterIds, "team2-p11"] })],
      ["a second innings without a target", withState({ target: null })],
      ["a first innings with a target", withState({ innings: 1 })],
      ["the same striker and non-striker", withState({ nonStrikerId: valid.state.strikerId })],
      ["more wickets than allowed", { ...valid, config: { ...valid.config, maxWickets: 0 } }],
      ["a missing state field", (() => { const { runs: _runs, ...rest } = valid.state; return { ...valid, state: rest }; })()],
    ])("rejects %s", (_label, message) => {
      expect(readyMessageSchema.safeParse(message).success).toBe(false);
    });
  });
});

describe("ready message: no replay-rejection field (every reconnect is replayed in full)", () => {
  it("never carries resumeRejected", () => {
    const message = toReadyMessage(snapshotAfter(30));
    expect("resumeRejected" in message).toBe(false);
    expect(JSON.stringify(message)).not.toContain("resumeRejected");
  });

  it("rejects a ready message that carries resumeRejected (strict schema)", () => {
    const valid = toReadyMessage(snapshotAfter(30));
    expect(readyMessageSchema.safeParse({ ...valid, resumeRejected: { requestedSince: 5, reason: "replay_too_large" } }).success).toBe(false);
  });
});

describe("resumed message", () => {
  const valid = { type: "resumed", matchId: "demo", requestedSince: 160, replayedThroughSeq: 165 } as const;

  it("is built for a completed replay", () => {
    expect(toResumedMessage("demo", 160, 165)).toEqual(valid);
    expect(resumedMessageSchema.safeParse(valid).success).toBe(true);
  });

  it("accepts an empty replay, where both cursors are equal", () => {
    expect(toResumedMessage("demo", 165, 165)).toEqual({ ...valid, requestedSince: 165 });
    expect(toResumedMessage("demo", 0, 0)).toMatchObject({ requestedSince: 0, replayedThroughSeq: 0 });
  });

  it("accepts a replay from the first ball (since=0)", () => {
    expect(toResumedMessage("demo", 0, 165)).toMatchObject({ requestedSince: 0, replayedThroughSeq: 165 });
  });

  it("round-trips through JSON with exactly its four fields", () => {
    const message = toResumedMessage("demo", 160, 165);
    expect(resumedMessageSchema.parse(JSON.parse(JSON.stringify(message)))).toEqual(message);
    expect(Object.keys(message).sort()).toEqual(["matchId", "replayedThroughSeq", "requestedSince", "type"]);
  });

  it.each(["type", "matchId", "requestedSince", "replayedThroughSeq"])("requires %s", (key) => {
    const copy: Record<string, unknown> = { ...valid };
    delete copy[key];
    expect(resumedMessageSchema.safeParse(copy).success).toBe(false);
  });

  it.each<[string, Record<string, unknown>]>([
    ["another type", { type: "ready" }],
    ["an empty matchId", { matchId: "" }],
    ["a negative requestedSince", { requestedSince: -1 }],
    ["a negative replayedThroughSeq", { requestedSince: 0, replayedThroughSeq: -1 }],
    ["a fractional requestedSince", { requestedSince: 1.5 }],
    ["a fractional replayedThroughSeq", { replayedThroughSeq: 165.5 }],
    ["a string seq", { replayedThroughSeq: "165" }],
    ["a seq above INT4", { replayedThroughSeq: 2 ** 31 }],
    ["NaN", { requestedSince: Number.NaN }],
    ["replayedThroughSeq below requestedSince", { requestedSince: 166, replayedThroughSeq: 165 }],
    ["an unknown field", { lastSeq: 165 }],
  ])("rejects %s", (_label, overrides) => {
    expect(resumedMessageSchema.safeParse({ ...valid, ...overrides }).success).toBe(false);
  });

  it("throws from toResumedMessage instead of emitting an invalid message", () => {
    expect(() => toResumedMessage("demo", 166, 165)).toThrow(ZodError);
    expect(() => toResumedMessage("", 0, 0)).toThrow(ZodError);
  });
});
