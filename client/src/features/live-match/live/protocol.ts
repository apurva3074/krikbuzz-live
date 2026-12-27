/**
 * The live WebSocket protocol, as the backend implements it
 * (server/src/modules/realtime/realtime.messages.ts and realtime.gateway.ts;
 * docs/realtime.md).
 *
 * `ws(s)://<host>/ws?matchId=<id>[&since=<seq>]`. The connection is
 * anonymous and the client sends nothing. The server sends JSON text
 * messages: `ready`, `ball` and `resumed`, and, once the connection is
 * announced, `leaderboard` (the prediction leaderboard after a settlement)
 * `chat` (one committed chat message with its own per-match `seq`) and
 * `commentary` (one AI commentary line for ball `ballSeq`, sent after it).
 * None of these is a delivery: they never move the ball cursor. There are no
 * application-level heartbeat or error messages (the server's pings are
 * WebSocket control frames, answered by the browser) and errors arrive as
 * close codes.
 */
import { parseBallEvent } from '../../../api/matches.parse'
import type { BallEvent } from '../../../api/types/ball'
import { MATCH_STATUSES, type MatchStatus } from '../../../api/types/match'
import { field, invalid, readArray, readInt, readNullable, readOneOf, readRecord, readString } from '../../../api/validate'

export const WS_PATH = '/ws'

/** First message of a fresh connection: the persisted match state after ball `lastSeq`. */
export interface ReadyMessage {
  type: 'ready'
  matchId: string
  /** Seq of the latest ball included in the snapshot (0 = none yet). */
  lastSeq: number
  match: { name: string; status: MatchStatus }
  state: {
    loopNo: number
    innings: 1 | 2
    runs: number
    wickets: number
    legalBalls: number
    /** Positions for the next delivery. */
    strikerId: string
    nonStrikerId: string
    /** Bowler of the over in progress; null between overs. */
    currentBowlerId: string | null
    /** Bowler of the last completed over (cannot bowl the next one). */
    previousBowlerId: string | null
    /** Dismissed batters of this innings, in order. */
    dismissedBatterIds: string[]
    /** Runs to reach in the second innings; null in the first. */
    target: number | null
  }
  /** Innings limits. */
  config: { maxLegalBalls: number; maxWickets: number }
}

/** Sent once on a reconnect when the replay of (requestedSince, replayedThroughSeq] is complete. */
export interface ResumedMessage {
  type: 'resumed'
  matchId: string
  requestedSince: number
  replayedThroughSeq: number
}

export interface LeaderboardEntry {
  rank: number
  userId: string
  name: string
  points: number
}

/**
 * The prediction leaderboard after ball `seq` settled predictions.
 * `asOfSeq` orders leaderboards: keep the one with the highest (this message
 * or GET /api/matches/:id/leaderboard).
 */
export interface LeaderboardMessage {
  type: 'leaderboard'
  matchId: string
  seq: number
  asOfSeq: number
  entries: LeaderboardEntry[]
}

/** A match chat message (GET /api/matches/:id/chat and the `chat` event). */
export interface ChatMessageView {
  id: string
  matchId: string
  /** Per match, 1, 2, 3, ... in commit order; independent of ball seqs. */
  seq: number
  text: string
  createdAt: string
  user: { id: string; name: string }
}

/** One committed chat message. Missed ones are recovered over REST (`?after=`). */
export interface ChatEvent {
  type: 'chat'
  matchId: string
  message: ChatMessageView
}

/**
 * One AI commentary line for ball `ballSeq`, sent once it is written (after
 * the ball). Never replayed; missed lines come with GET /api/matches/:id/balls.
 */
export interface CommentaryEvent {
  type: 'commentary'
  matchId: string
  ballSeq: number
  text: string
}

export type ServerMessage = ReadyMessage | ResumedMessage | BallEvent | LeaderboardMessage | ChatEvent | CommentaryEvent

/**
 * - binary-frame / malformed-json: the content is unknown (it may have been a ball).
 * - invalid-message: a message that fails validation; `messageType` names its
 *   type when it had a known one, and `seq` the ball's seq when still readable.
 * - unknown-type: a well-formed message of a type this client does not know.
 * - unexpected-message: a valid message at the wrong point of the protocol
 *   (a ball before `ready`, a second or misplaced `ready`/`resumed`, another match's message).
 */
export type ProtocolErrorKind = 'binary-frame' | 'malformed-json' | 'invalid-message' | 'unknown-type' | 'unexpected-message'

export interface ProtocolError {
  kind: ProtocolErrorKind
  message: string
  /** The message's `type`, when it had a string one. */
  messageType?: string
  /** For an invalid ball: its seq, when it is a positive safe integer. */
  seq?: number
}

export type ParsedServerMessage = { ok: true; message: ServerMessage } | { ok: false; error: ProtocolError }

const readId = (value: unknown, path: string) => readString(value, path, { nonEmpty: true })
const readCount = (value: unknown, path: string) => readInt(value, path, 0)

export function parseReadyMessage(value: unknown, path = 'ready'): ReadyMessage {
  const record = readRecord(value, path)
  const get = (key: string) => field(record, key, path)
  const match = readRecord(get('match'), `${path}.match`)
  const state = readRecord(get('state'), `${path}.state`)
  const config = readRecord(get('config'), `${path}.config`)
  const s = (key: string) => field(state, key, `${path}.state`)
  const sp = (key: string) => `${path}.state.${key}`

  const message: ReadyMessage = {
    type: readOneOf(get('type'), `${path}.type`, ['ready'] as const),
    matchId: readId(get('matchId'), `${path}.matchId`),
    lastSeq: readCount(get('lastSeq'), `${path}.lastSeq`),
    match: {
      name: readString(field(match, 'name', `${path}.match`), `${path}.match.name`),
      status: readOneOf(field(match, 'status', `${path}.match`), `${path}.match.status`, MATCH_STATUSES),
    },
    state: {
      loopNo: readInt(s('loopNo'), sp('loopNo'), 1),
      innings: readOneOf(s('innings'), sp('innings'), [1, 2] as const),
      runs: readCount(s('runs'), sp('runs')),
      wickets: readCount(s('wickets'), sp('wickets')),
      legalBalls: readCount(s('legalBalls'), sp('legalBalls')),
      strikerId: readId(s('strikerId'), sp('strikerId')),
      nonStrikerId: readId(s('nonStrikerId'), sp('nonStrikerId')),
      currentBowlerId: readNullable(s('currentBowlerId'), sp('currentBowlerId'), readId),
      previousBowlerId: readNullable(s('previousBowlerId'), sp('previousBowlerId'), readId),
      dismissedBatterIds: readArray(s('dismissedBatterIds'), sp('dismissedBatterIds')).map((id, i) => readId(id, `${sp('dismissedBatterIds')}[${i}]`)),
      target: readNullable(s('target'), sp('target'), (v, p) => readInt(v, p, 1)),
    },
    config: {
      maxLegalBalls: readInt(field(config, 'maxLegalBalls', `${path}.config`), `${path}.config.maxLegalBalls`, 1),
      maxWickets: readInt(field(config, 'maxWickets', `${path}.config`), `${path}.config.maxWickets`, 1),
    },
  }

  // The backend's readyMessageSchema refinements.
  const { state: st, config: cfg } = message
  if (st.dismissedBatterIds.length !== st.wickets) invalid(sp('dismissedBatterIds'), 'must hold one batter per wicket')
  if (st.wickets > cfg.maxWickets) invalid(sp('wickets'), 'exceeds config.maxWickets')
  if (st.legalBalls > cfg.maxLegalBalls) invalid(sp('legalBalls'), 'exceeds config.maxLegalBalls')
  if (message.lastSeq < st.legalBalls) invalid(`${path}.lastSeq`, 'cannot be lower than state.legalBalls')
  if ((st.innings === 2) !== (st.target !== null)) invalid(sp('target'), 'must be set exactly in the second innings')
  if (st.strikerId === st.nonStrikerId) invalid(sp('nonStrikerId'), 'must differ from strikerId')
  return message
}

export function parseResumedMessage(value: unknown, path = 'resumed'): ResumedMessage {
  const record = readRecord(value, path)
  const get = (key: string) => field(record, key, path)
  const message: ResumedMessage = {
    type: readOneOf(get('type'), `${path}.type`, ['resumed'] as const),
    matchId: readId(get('matchId'), `${path}.matchId`),
    requestedSince: readCount(get('requestedSince'), `${path}.requestedSince`),
    replayedThroughSeq: readCount(get('replayedThroughSeq'), `${path}.replayedThroughSeq`),
  }
  if (message.replayedThroughSeq < message.requestedSince) invalid(`${path}.replayedThroughSeq`, 'cannot be lower than requestedSince')
  return message
}

export function parseLeaderboardEntries(value: unknown, path: string): LeaderboardEntry[] {
  return readArray(value, path).map((item, i) => {
    const p = `${path}[${i}]`
    const record = readRecord(item, p)
    return {
      rank: readInt(field(record, 'rank', p), `${p}.rank`, 1),
      userId: readId(field(record, 'userId', p), `${p}.userId`),
      name: readString(field(record, 'name', p), `${p}.name`),
      points: readCount(field(record, 'points', p), `${p}.points`),
    }
  })
}

export function parseLeaderboardMessage(value: unknown, path = 'leaderboard'): LeaderboardMessage {
  const record = readRecord(value, path)
  const get = (key: string) => field(record, key, path)
  return {
    type: readOneOf(get('type'), `${path}.type`, ['leaderboard'] as const),
    matchId: readId(get('matchId'), `${path}.matchId`),
    seq: readInt(get('seq'), `${path}.seq`, 1),
    asOfSeq: readCount(get('asOfSeq'), `${path}.asOfSeq`),
    entries: parseLeaderboardEntries(get('entries'), `${path}.entries`),
  }
}

export function parseChatMessageView(value: unknown, path = 'message'): ChatMessageView {
  const record = readRecord(value, path)
  const get = (key: string) => field(record, key, path)
  const user = readRecord(get('user'), `${path}.user`)
  const createdAt = readString(get('createdAt'), `${path}.createdAt`, { nonEmpty: true })
  if (Number.isNaN(Date.parse(createdAt))) invalid(`${path}.createdAt`, 'must be a date')
  return {
    id: readId(get('id'), `${path}.id`),
    matchId: readId(get('matchId'), `${path}.matchId`),
    seq: readInt(get('seq'), `${path}.seq`, 1),
    text: readString(get('text'), `${path}.text`, { nonEmpty: true }),
    createdAt,
    user: {
      id: readId(field(user, 'id', `${path}.user`), `${path}.user.id`),
      name: readId(field(user, 'name', `${path}.user`), `${path}.user.name`),
    },
  }
}

export function parseChatEvent(value: unknown, path = 'chat'): ChatEvent {
  const record = readRecord(value, path)
  const event: ChatEvent = {
    type: readOneOf(field(record, 'type', path), `${path}.type`, ['chat'] as const),
    matchId: readId(field(record, 'matchId', path), `${path}.matchId`),
    message: parseChatMessageView(field(record, 'message', path), `${path}.message`),
  }
  if (event.message.matchId !== event.matchId) invalid(`${path}.message.matchId`, 'must equal matchId')
  return event
}

export function parseCommentaryEvent(value: unknown, path = 'commentary'): CommentaryEvent {
  const record = readRecord(value, path)
  return {
    type: readOneOf(field(record, 'type', path), `${path}.type`, ['commentary'] as const),
    matchId: readId(field(record, 'matchId', path), `${path}.matchId`),
    ballSeq: readInt(field(record, 'ballSeq', path), `${path}.ballSeq`, 1),
    text: readString(field(record, 'text', path), `${path}.text`, { nonEmpty: true }),
  }
}

/** Decodes and validates one WebSocket message's data. Never throws. */
export function parseServerMessage(data: unknown): ParsedServerMessage {
  if (typeof data !== 'string') {
    return { ok: false, error: { kind: 'binary-frame', message: 'expected a text frame; the server only sends JSON text' } }
  }
  let decoded: unknown
  try {
    decoded = JSON.parse(data)
  } catch {
    return { ok: false, error: { kind: 'malformed-json', message: 'the message is not valid JSON' } }
  }
  const type = typeof decoded === 'object' && decoded !== null && !Array.isArray(decoded) ? (decoded as { type?: unknown }).type : undefined
  try {
    if (type === 'ball') return { ok: true, message: parseBallEvent(decoded, 'ball') }
    if (type === 'ready') return { ok: true, message: parseReadyMessage(decoded) }
    if (type === 'resumed') return { ok: true, message: parseResumedMessage(decoded) }
    if (type === 'leaderboard') return { ok: true, message: parseLeaderboardMessage(decoded) }
    if (type === 'chat') return { ok: true, message: parseChatEvent(decoded) }
    if (type === 'commentary') return { ok: true, message: parseCommentaryEvent(decoded) }
  } catch (error) {
    const invalid: ProtocolError = { kind: 'invalid-message', message: error instanceof Error ? error.message : String(error), messageType: type as string }
    const seq = (decoded as { seq?: unknown }).seq
    if (type === 'ball' && typeof seq === 'number' && Number.isSafeInteger(seq) && seq >= 1) invalid.seq = seq
    return { ok: false, error: invalid }
  }
  if (typeof type === 'string') {
    return { ok: false, error: { kind: 'unknown-type', message: `unknown message type ${JSON.stringify(type)}`, messageType: type } }
  }
  return { ok: false, error: { kind: 'invalid-message', message: 'the message has no string "type"' } }
}

/** Close codes the backend sends (realtime.gateway.ts CLOSE_CODES), plus the browser's 1006. */
export const CLOSE_CODES = {
  NORMAL: 1000,
  GOING_AWAY: 1001,
  ABNORMAL: 1006,
  MESSAGE_TOO_BIG: 1009,
  INTERNAL_ERROR: 1011,
  TRY_AGAIN_LATER: 1013,
  BAD_MESSAGE: 4400,
  UNAUTHENTICATED: 4401,
  MATCH_NOT_FOUND: 4404,
  AUTH_TIMEOUT: 4408,
  INVALID_CURSOR: 4409,
  TOO_MANY_CONNECTIONS: 4429,
} as const

/**
 * What a close asks the client to do (docs/realtime.md "Close codes").
 * - `resume`: reconnect with backoff, with since = the cursor.
 * - `fresh`: reconnect with backoff, without since (4409: since is ahead of the history).
 * - `stop-not-found` / `stop-client-error`: do not reconnect.
 *
 * 4401, 4408 and 4429 concern an optional token, which this client never
 * sends; were they to arrive anyway, reconnecting (without a token) is what
 * the protocol advises. A refused upgrade (HTTP 4xx/5xx) reaches the browser
 * only as a 1006 close, so it is retried with backoff like a lost
 * connection. Codes the backend does not define are treated the same way.
 */
export type CloseAction = 'resume' | 'fresh' | 'stop-not-found' | 'stop-client-error'

export function closeAction(code: number): CloseAction {
  switch (code) {
    case CLOSE_CODES.MATCH_NOT_FOUND:
      return 'stop-not-found'
    case CLOSE_CODES.BAD_MESSAGE:
    case CLOSE_CODES.MESSAGE_TOO_BIG:
      return 'stop-client-error'
    case CLOSE_CODES.INVALID_CURSOR:
      return 'fresh'
    default:
      return 'resume'
  }
}

export function liveSocketUrl(wsBaseUrl: string, matchId: string, since: number | null): string {
  const query = `matchId=${encodeURIComponent(matchId)}${since === null ? '' : `&since=${since}`}`
  return `${wsBaseUrl}${WS_PATH}?${query}`
}
