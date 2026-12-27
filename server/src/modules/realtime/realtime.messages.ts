/**
 * Server -> client WebSocket messages for live matches:
 * - `ball`: one persisted delivery;
 * - `ready`: the match snapshot a fresh connection starts from;
 * - `resumed`: a reconnect's replay is complete;
 * - `chat`: one committed match chat message (its own gap-free per-match
 *   `message.seq`, independent of ball seqs). Like `leaderboard`, sent only
 *   to LIVE subscribers, never replayed, never moving the ball cursor;
 *   clients recover missed messages with GET /api/matches/:id/chat?after=.
 * - `commentary`: one AI commentary line for ball `ballSeq`, sent when it
 *   is written (after the ball). LIVE subscribers only, never replayed,
 *   never moving the cursor; missed lines are in GET /api/matches/:id/balls.
 * - `leaderboard`: the prediction leaderboard after a ball settled
 *   predictions. Sent only after `ready`/`resumed`, never counted as a
 *   delivery: it does not move the cursor and is not replayed (clients
 *   read GET /api/matches/:id/leaderboard when they (re)connect).
 * All are strict Zod schemas: unknown or internal fields (database ids,
 * timestamps) are rejected, and every message is validated before it is sent.
 *
 * CURSOR SEMANTICS (`/ws?matchId=<id>&since=<seq>`)
 *
 * Every Ball of a match has a unique, gap-free `seq` (1, 2, 3, ...) that
 * never resets across innings or loops. A client's cursor is the seq of
 * the last delivery it has applied (0 = none). A connection uses exactly
 * one of the two modes below; a snapshot and a replay are never mixed.
 *
 * Fresh connection (no `since`):
 *   1. Send `ready`: a snapshot of the persisted state after delivery
 *      `lastSeq` (0 before the first ball).
 *   2. Then send `ball` events strictly after the snapshot's `lastSeq`:
 *      lastSeq+1, lastSeq+2, ... in ascending order, no gaps, no repeats.
 *
 * Reconnect (`since=S`, the last seq the client applied; `since=0` means
 * "from the first ball"). No `ready` and no snapshot are sent:
 *   1. Establish the live subscription and buffer incoming events BEFORE
 *      replaying, so nothing committed during replay is missed.
 *   2. Capture a replay boundary H: the latest persisted seq (H >= S; when
 *      nothing is newer than S, H = S and the replay is empty).
 *   3. Replay the persisted `ball` events with seq in (S, H], in ascending
 *      order.
 *   4. Send `resumed` with requestedSince = S and replayedThroughSeq = H.
 *      It is sent only after every replay event through H has been sent,
 *      so it tells the client its cursor is now H.
 *   5. Flush the buffered events with seq > H in ascending order, dropping
 *      any seq already sent.
 *   6. Continue live delivery.
 *
 * A reconnect is always replayed in full, however far behind S is: the
 * server reads (S, H] in bounded pages and sends them at the client's pace.
 * There is no snapshot fallback and nothing in (S, H] is skipped.
 *
 * In both modes the client's next expected `ball` seq is always cursor+1
 * (after `ready`: lastSeq+1; after `resumed`: replayedThroughSeq+1);
 * anything else is a protocol violation.
 */
import { z } from "zod";
import type { Delivery, InningsState, WicketType } from "../scoring/scoring.types.js";
import { INT4_MAX } from "../simulator/simulator.innings.js";
import { ballInOver as expectedBallInOver, deriveExtraType, toBallCreateData } from "../simulator/simulator.mappers.js";
import type { ChatMessageView } from "../chat/chat.repository.js";
import type { Leaderboard } from "../predictions/predictions.repository.js";
import type { MatchSnapshot } from "../simulator/simulator.repository.js";

const count = z.int().min(0).max(INT4_MAX);
const playerId = z.string().min(1);
const penalty = z.union([z.literal(0), z.literal(1)]);
const innings = z.union([z.literal(1), z.literal(2)]);
const loopNo = z.int().min(1).max(INT4_MAX);

const WICKET_TYPES = ["bowled", "caught", "lbw", "stumped", "hitWicket", "runOut"] as const satisfies readonly WicketType[];
/** Compile-time check: the schema's wicket types are exactly the engine's. */
type MissingWicketTypes = Exclude<WicketType, (typeof WICKET_TYPES)[number]>;
const _allWicketTypesCovered: MissingWicketTypes extends never ? true : never = true;
void _allWicketTypesCovered;

export const MATCH_STATUSES = ["UPCOMING", "LIVE", "COMPLETED"] as const;

/**
 * One persisted delivery. Field names and values follow the engine's
 * Delivery (`runsBat`, `wicketType` such as "runOut"), plus the Ball row's
 * persisted summary columns (`ballInOver`, `extraRuns`, `totalRuns`,
 * `isLegal`, `isWicket`, `extraType`). `over` is zero-based; `ballInOver`
 * is legal balls before this delivery % 6 + 1 (a wide or no-ball shares
 * the number of the ball still to be bowled). `runsAfter`, `wicketsAfter`
 * and `legalBallsAfter` are the innings score after this delivery.
 *
 * Player names are additional, display-only fields next to the unchanged
 * ids: `strikerName`, `nonStrikerName`, `bowlerName`, and `playerOutName`
 * (the dismissed player, on a wicket). Always present; null when the id has
 * no Player row, or names were temporarily unavailable. `playerOutName` is
 * null whenever `playerOutId` is.
 */
export const ballEventSchema = z
  .strictObject({
    type: z.literal("ball"),
    matchId: z.string().min(1),
    seq: z.int().min(1).max(INT4_MAX),
    loopNo,
    innings,
    over: count,
    ballInOver: z.int().min(1).max(6),

    strikerId: playerId,
    nonStrikerId: playerId,
    bowlerId: playerId,

    runsBat: count,
    widePenalty: penalty,
    wideCompletedRuns: count,
    noBallPenalty: penalty,
    byeRuns: count,
    legByeRuns: count,
    extraRuns: count,
    totalRuns: count,
    extraType: z.enum(["WIDE", "NO_BALL", "BYE", "LEG_BYE"]).nullable(),
    isLegal: z.boolean(),

    isWicket: z.boolean(),
    wicketType: z.enum(WICKET_TYPES).nullable(),
    playerOutId: playerId.nullable(),
    nextBatterId: playerId.nullable(),

    strikerName: z.string().min(1).nullable(),
    nonStrikerName: z.string().min(1).nullable(),
    bowlerName: z.string().min(1).nullable(),
    playerOutName: z.string().min(1).nullable(),

    runsAfter: count,
    wicketsAfter: count,
    legalBallsAfter: count,
  })
  .superRefine((e, ctx) => {
    const issue = (message: string) => ctx.addIssue({ code: "custom", message });
    // The same invariants the Ball table's CHECK constraints and mappers enforce.
    if (e.extraRuns !== e.widePenalty + e.wideCompletedRuns + e.noBallPenalty + e.byeRuns + e.legByeRuns) {
      issue("extraRuns must equal the sum of the extras");
    }
    if (e.totalRuns !== e.runsBat + e.extraRuns) issue("totalRuns must equal runsBat + extraRuns");
    if (e.isLegal !== (e.widePenalty === 0 && e.noBallPenalty === 0)) issue("isLegal must match the wide/no-ball penalties");
    if (e.isWicket !== (e.wicketType !== null)) issue("isWicket must match wicketType");
    if ((e.playerOutId === null) !== (e.wicketType === null)) issue("playerOutId must be set exactly on a wicket");
    if (e.nextBatterId !== null && e.wicketType === null) issue("nextBatterId requires a wicket");
    if (e.playerOutId === null && e.playerOutName !== null) issue("playerOutName requires playerOutId");
    if (e.extraType !== deriveExtraType(e)) issue("extraType does not match the extras");
    if (e.legalBallsAfter - (e.isLegal ? 1 : 0) < 0) issue("legalBallsAfter is too low for this delivery");
    else if (e.ballInOver !== expectedBallInOver(e)) issue("ballInOver does not match legalBallsAfter");
  });

export type BallEvent = z.infer<typeof ballEventSchema>;

/** Player names by id, for ball events. Pure lookup: never touches a database. */
export interface PlayerNames {
  /** The player's name, or null when it is unknown. */
  nameOf(playerId: string): string | null;
}

/** No names at all: every name field is null. */
export const NO_PLAYER_NAMES: PlayerNames = Object.freeze({ nameOf: () => null });

/**
 * The first message of a fresh connection: the persisted match state after
 * delivery `lastSeq`. `state` holds MatchState's innings fields as stored;
 * `config` the innings limits. Live `ball` events that follow start at
 * lastSeq + 1.
 */
export const readyMessageSchema = z
  .strictObject({
    type: z.literal("ready"),
    matchId: z.string().min(1),
    /** Seq of the latest delivery included in the snapshot (0 = none yet). */
    lastSeq: count,
    match: z.strictObject({
      name: z.string(),
      status: z.enum(MATCH_STATUSES),
    }),
    state: z.strictObject({
      loopNo,
      innings,
      runs: count,
      wickets: count,
      legalBalls: count,
      strikerId: playerId,
      nonStrikerId: playerId,
      /** Bowler of the over in progress; null between overs. */
      currentBowlerId: playerId.nullable(),
      /** Bowler of the last completed over (cannot bowl the next one). */
      previousBowlerId: playerId.nullable(),
      /** Dismissed batters of this innings, in order of dismissal. */
      dismissedBatterIds: z.array(playerId),
      /** Runs to reach in the second innings; null in the first. */
      target: z.int().min(1).max(INT4_MAX).nullable(),
    }),
    config: z.strictObject({
      maxLegalBalls: z.int().min(1).max(INT4_MAX),
      maxWickets: z.int().min(1).max(INT4_MAX),
    }),
  })
  .superRefine((m, ctx) => {
    const issue = (message: string) => ctx.addIssue({ code: "custom", message });
    if (m.state.dismissedBatterIds.length !== m.state.wickets) issue("dismissedBatterIds must hold one batter per wicket");
    if (m.state.wickets > m.config.maxWickets) issue("wickets exceed maxWickets");
    if (m.state.legalBalls > m.config.maxLegalBalls) issue("legalBalls exceed maxLegalBalls");
    if (m.lastSeq < m.state.legalBalls) issue("lastSeq cannot be lower than legalBalls");
    if ((m.state.innings === 2) !== (m.state.target !== null)) issue("a target is set exactly in the second innings");
    if (m.state.strikerId === m.state.nonStrikerId) issue("striker and non-striker must differ");
  });

export type ReadyMessage = z.infer<typeof readyMessageSchema>;

/**
 * The `ball` event for a persisted delivery (as returned by
 * loadDeliveriesAfter / fromBallRecord). Nothing is scored here: the
 * summary columns are the same mapper values the Ball row was written with
 * and that fromBallRecord verified on read. Names come from `names` (a
 * synchronous lookup the caller filled beforehand, e.g. a PlayerDirectory
 * after ensure()). Throws a ZodError if the result is not a valid event.
 */
export function toBallEvent(delivery: Delivery, names: PlayerNames = NO_PLAYER_NAMES): BallEvent {
  const persisted = toBallCreateData(delivery);
  return ballEventSchema.parse({
    type: "ball",
    matchId: delivery.matchId,
    seq: delivery.seq,
    loopNo: delivery.loopNo,
    innings: delivery.innings,
    over: delivery.over,
    ballInOver: persisted.ballInOver,
    strikerId: delivery.strikerId,
    nonStrikerId: delivery.nonStrikerId,
    bowlerId: delivery.bowlerId,
    runsBat: delivery.runsBat,
    widePenalty: delivery.widePenalty,
    wideCompletedRuns: delivery.wideCompletedRuns,
    noBallPenalty: delivery.noBallPenalty,
    byeRuns: delivery.byeRuns,
    legByeRuns: delivery.legByeRuns,
    extraRuns: persisted.extraRuns,
    totalRuns: persisted.totalRuns,
    extraType: persisted.extraType,
    isLegal: persisted.isLegal,
    isWicket: persisted.isWicket,
    wicketType: delivery.wicketType,
    playerOutId: delivery.playerOutId,
    nextBatterId: delivery.nextBatterId,
    strikerName: names.nameOf(delivery.strikerId),
    nonStrikerName: names.nameOf(delivery.nonStrikerId),
    bowlerName: names.nameOf(delivery.bowlerId),
    playerOutName: delivery.playerOutId === null ? null : names.nameOf(delivery.playerOutId),
    runsAfter: delivery.runsAfter,
    wicketsAfter: delivery.wicketsAfter,
    legalBallsAfter: delivery.legalBallsAfter,
  });
}

export class InvalidSnapshotError extends Error {
  constructor(message: string) {
    super(`Cannot build a ready message: ${message}`);
    this.name = "InvalidSnapshotError";
  }
}

/**
 * The `ready` message for a snapshot from loadMatchSnapshot. Copies the
 * persisted fields only. Throws InvalidSnapshotError if the snapshot's cursor or
 * identity does not match its state, and a ZodError if the result is not a
 * valid message.
 */
export function toReadyMessage(snapshot: MatchSnapshot): ReadyMessage {
  const { match, state, config, lastSeq } = snapshot;
  if (lastSeq !== state.lastSeq) {
    throw new InvalidSnapshotError(`lastSeq ${lastSeq} does not match the state's lastSeq ${state.lastSeq}`);
  }
  if (match.id !== state.matchId) throw new InvalidSnapshotError("the match and its state disagree on the match id");
  if (state.isCompleted) throw new InvalidSnapshotError("a completed innings state is never served");
  return readyMessageSchema.parse({
    type: "ready",
    matchId: match.id,
    lastSeq,
    match: { name: match.name, status: match.status },
    state: snapshotState(state),
    config: { maxLegalBalls: config.maxLegalBalls, maxWickets: config.maxWickets },
  });
}

function snapshotState(state: InningsState): ReadyMessage["state"] {
  return {
    loopNo: state.loopNo,
    innings: state.innings as 1 | 2,
    runs: state.runs,
    wickets: state.wickets,
    legalBalls: state.legalBalls,
    strikerId: state.strikerId,
    nonStrikerId: state.nonStrikerId,
    currentBowlerId: state.currentBowlerId,
    previousBowlerId: state.previousBowlerId,
    dismissedBatterIds: [...state.dismissedBatterIds],
    target: state.target,
  };
}

/**
 * Sent once on a reconnect, after the replay of (requestedSince,
 * replayedThroughSeq] is complete: the client's cursor is now
 * replayedThroughSeq, and live `ball` events continue from
 * replayedThroughSeq + 1. When both values are equal, nothing was replayed.
 */
export const resumedMessageSchema = z
  .strictObject({
    type: z.literal("resumed"),
    matchId: z.string().min(1),
    /** The `since` cursor the client supplied. */
    requestedSince: count,
    /** The highest seq included in the replay (the boundary H). */
    replayedThroughSeq: count,
  })
  .superRefine((m, ctx) => {
    if (m.replayedThroughSeq < m.requestedSince) {
      ctx.addIssue({ code: "custom", message: "replayedThroughSeq cannot be lower than requestedSince" });
    }
  });

export type ResumedMessage = z.infer<typeof resumedMessageSchema>;

/** The `resumed` message for a completed replay. Throws a ZodError if invalid. */
export function toResumedMessage(matchId: string, requestedSince: number, replayedThroughSeq: number): ResumedMessage {
  return resumedMessageSchema.parse({ type: "resumed", matchId, requestedSince, replayedThroughSeq });
}

/**
 * The prediction leaderboard of a match, sent to live subscribers after ball
 * `seq` settled or voided predictions. `asOfSeq` is MatchState.lastSeq in the
 * same database snapshot as the totals: a client keeps the leaderboard with
 * the highest asOfSeq (from this message or the REST endpoint) and ignores
 * older ones. Entries carry only the rank, user id, display name and points.
 */
export const leaderboardMessageSchema = z.strictObject({
  type: z.literal("leaderboard"),
  matchId: z.string().min(1),
  seq: z.int().min(1).max(INT4_MAX),
  asOfSeq: count,
  entries: z.array(
    z.strictObject({
      rank: z.int().min(1),
      userId: z.string().min(1),
      name: z.string(),
      points: count,
    }),
  ),
});

export type LeaderboardMessage = z.infer<typeof leaderboardMessageSchema>;

/** The `leaderboard` message for a leaderboard read after ball `seq`. Throws a ZodError if invalid. */
export function toLeaderboardMessage(leaderboard: Leaderboard, seq: number): LeaderboardMessage {
  return leaderboardMessageSchema.parse({
    type: "leaderboard",
    matchId: leaderboard.matchId,
    seq,
    asOfSeq: leaderboard.asOfSeq,
    entries: leaderboard.entries.map(({ rank, userId, name, points }) => ({ rank, userId, name, points })),
  });
}

/** A chat message as stored and sent: the repository's ChatMessageView, strictly. */
export const chatMessageViewSchema = z.strictObject({
  id: z.string().min(1),
  matchId: z.string().min(1),
  seq: z.int().min(1).max(INT4_MAX),
  text: z.string().min(1).max(2_000),
  createdAt: z.iso.datetime(),
  user: z.strictObject({ id: z.string().min(1), name: z.string().min(1) }),
});

export const chatEventSchema = z.strictObject({
  type: z.literal("chat"),
  matchId: z.string().min(1),
  message: chatMessageViewSchema,
});

export type ChatEvent = z.infer<typeof chatEventSchema>;

/** The `chat` event for a committed message. Throws a ZodError if invalid. */
export function toChatEvent(message: ChatMessageView): ChatEvent {
  return chatEventSchema.parse({ type: "chat", matchId: message.matchId, message });
}

/**
 * One AI commentary line for ball `ballSeq`, written (and sent) after that
 * ball: it never moves the ball cursor and is never replayed. Like `chat`,
 * sent only to LIVE subscribers; clients recover missed lines from
 * GET /api/matches/:id/balls (each ball's `commentary`).
 */
export const commentaryEventSchema = z.strictObject({
  type: z.literal("commentary"),
  matchId: z.string().min(1),
  ballSeq: z.int().min(1).max(INT4_MAX),
  text: z.string().min(1).max(1_000),
});

export type CommentaryEvent = z.infer<typeof commentaryEventSchema>;

/** The `commentary` event for a stored line. Throws a ZodError if invalid. */
export function toCommentaryEvent(line: { matchId: string; ballSeq: number; text: string }): CommentaryEvent {
  return commentaryEventSchema.parse({ type: "commentary", matchId: line.matchId, ballSeq: line.ballSeq, text: line.text });
}
