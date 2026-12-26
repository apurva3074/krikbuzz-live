/**
 * Module 05.1.4.1: one test (or more) per finding of the WebSocket reliability audit.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../../api/http'
import { parseMatch } from '../../../api/matches.parse'
import type { BallEvent } from '../../../api/types/ball'
import { openingBalls, summaryPayloadAfter } from '../../../test/fixtures/innings'
import { FakeNetwork, READY_AFTER_OPENING_OVER, resumedMessage, socketRecorder } from '../../../test/fixtures/live'
import type { LiveMatch } from '../state/liveMatch.types'
import { LiveConnection, type ConnectionStatus, type LiveConnectionOptions, type ProtocolErrorDisposition } from './connection'
import type { ProtocolError, ServerMessage } from './protocol'
import {
  DEFAULT_REQUEST_TIMEOUT_MS,
  HistoryTimeoutError,
  LiveMatchSession,
  MAX_INVALID_BALLS_AT_CURSOR,
  type FetchHistory,
  type LiveMatchSessionOptions,
} from './session'

const balls = openingBalls()
const ball = (seq: number) => balls[seq - 1]!
const range = (from: number, to: number) => balls.slice(from - 1, to)
/** Ball 9 as a frame cut off mid-message. */
const truncated = (seq: number) => JSON.stringify(ball(seq)).slice(0, 40)
/** A ball whose totals do not add up: invalid, but with a readable seq. */
const invalidBall = (seq: number) => ({ ...ball(seq), totalRuns: 99 })

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

// ---------------------------------------------------------------------------
// Connection level
// ---------------------------------------------------------------------------

function connectionSetup(overrides: Partial<LiveConnectionOptions> = {}) {
  const recorder = socketRecorder()
  const messages: ServerMessage[] = []
  const errors: { error: ProtocolError; disposition: ProtocolErrorDisposition }[] = []
  const statuses: ConnectionStatus[] = []
  let cursor: number | null = null
  const connection = new LiveConnection({
    matchId: 'demo',
    wsBaseUrl: 'ws://localhost:5173',
    resumeFrom: () => cursor,
    onMessage: (message) => messages.push(message),
    onProtocolError: (error, disposition) => errors.push({ error, disposition }),
    onStatus: (status) => statuses.push(status),
    createSocket: recorder.createSocket,
    network: new FakeNetwork(),
    random: () => 1,
    ...overrides,
  })
  return { connection, messages, errors, statuses, ...recorder, setCursor: (value: number | null) => (cursor = value) }
}

describe('protocol violations reconnect with bounded backoff', () => {
  it('an invalid ready closes the socket and reconnects; repeated, it stops with protocol-error', () => {
    const t = connectionSetup()
    t.connection.start()
    const delays: number[] = []
    for (let i = 0; i < 3; i += 1) {
      t.latest().open()
      t.latest().send({ ...READY_AFTER_OPENING_OVER, config: { maxLegalBalls: 0, maxWickets: 10 } })
      expect(t.latest().closeCalls).toEqual([{ code: 1000, reason: 'protocol violation' }])
      if (t.connection.status.kind === 'reconnecting') {
        delays.push(t.connection.status.delayMs)
        vi.runOnlyPendingTimers()
      }
    }
    expect(delays).toEqual([1_000, 2_000])
    expect(t.connection.status).toMatchObject({ kind: 'stopped', reason: 'protocol-error', protocolError: { kind: 'invalid-message', messageType: 'ready' } })
    expect(t.sockets).toHaveLength(3)
    expect(t.messages).toEqual([])
    expect(t.errors.every((e) => e.disposition === 'connection-reset')).toBe(true)
    vi.runAllTimers()
    expect(t.sockets).toHaveLength(3)
  })

  it('an invalid resumed reconnects from the cursor, bounded the same way', () => {
    const t = connectionSetup({ maxProtocolViolations: 2 })
    t.setCursor(8)
    t.connection.start()
    t.latest().send(ball(9)) // a replayed ball is still delivered
    t.latest().send({ ...resumedMessage(8, 9), replayedThroughSeq: 7 })
    expect(t.messages).toEqual([ball(9)])
    expect(t.connection.status).toMatchObject({ kind: 'reconnecting', attempt: 1 })
    t.setCursor(9)
    vi.runOnlyPendingTimers()
    expect(t.latest().params.get('since')).toBe('9')
    t.latest().send({ ...resumedMessage(9, 9), requestedSince: 'x' })
    expect(t.connection.status).toMatchObject({ kind: 'stopped', reason: 'protocol-error' })
  })

  it('a valid resumed resets the retry attempts and the violation count', () => {
    const t = connectionSetup()
    t.setCursor(8)
    t.connection.start()
    t.latest().send({ type: 'resumed', matchId: 'demo' }) // invalid
    vi.runOnlyPendingTimers()
    t.latest().send({ type: 'resumed', matchId: 'demo' }) // invalid again: attempt 2
    expect(t.connection.status).toMatchObject({ kind: 'reconnecting', attempt: 2, delayMs: 2_000 })
    vi.runOnlyPendingTimers()
    t.latest().send(resumedMessage(8, 8)) // valid: live
    expect(t.connection.status).toEqual({ kind: 'live' })
    t.latest().serverClose(1006)
    expect(t.connection.status).toMatchObject({ kind: 'reconnecting', attempt: 1, delayMs: 1_000 })
    // The violation count restarted too: two more violations do not stop it.
    vi.runOnlyPendingTimers()
    t.latest().send({ type: 'resumed', matchId: 'demo' })
    vi.runOnlyPendingTimers()
    t.latest().send({ type: 'resumed', matchId: 'demo' })
    expect(t.connection.status.kind).toBe('reconnecting')
  })

  it('a second resumed on a resumed connection is a violation', () => {
    const t = connectionSetup()
    t.setCursor(8)
    t.connection.start()
    t.latest().send(resumedMessage(8, 8))
    t.latest().send(resumedMessage(8, 8))
    expect(t.errors).toMatchObject([{ error: { kind: 'unexpected-message', messageType: 'resumed' }, disposition: 'connection-reset' }])
    expect(t.connection.status.kind).toBe('reconnecting')
  })

  it('an unreadable frame before ready may have been the ready: violation, reconnect fresh', () => {
    const t = connectionSetup()
    t.connection.start()
    t.latest().send('{"type":"ready",')
    expect(t.errors).toMatchObject([{ error: { kind: 'malformed-json' }, disposition: 'connection-reset' }])
    vi.runOnlyPendingTimers()
    expect(t.latest().params.has('since')).toBe(false)
  })

  it('after the connection is live, unreadable frames and invalid balls are forwarded and the socket stays open', () => {
    const t = connectionSetup()
    t.connection.start()
    t.latest().send(READY_AFTER_OPENING_OVER)
    t.latest().send(truncated(9))
    t.latest().sendRaw(new ArrayBuffer(4))
    t.latest().send(invalidBall(9))
    expect(t.errors.map((e) => [e.error.kind, e.disposition])).toEqual([
      ['malformed-json', 'forwarded'],
      ['binary-frame', 'forwarded'],
      ['invalid-message', 'forwarded'],
    ])
    expect(t.errors[2]!.error).toMatchObject({ messageType: 'ball', seq: 9 })
    expect(t.latest().closeCalls).toEqual([])
    expect(t.connection.status).toEqual({ kind: 'live' })
  })

  it('an invalid ball replayed before resumed is forwarded (it is a ball, not the boundary)', () => {
    const t = connectionSetup()
    t.setCursor(8)
    t.connection.start()
    t.latest().send(invalidBall(9))
    expect(t.errors).toMatchObject([{ error: { kind: 'invalid-message', seq: 9 }, disposition: 'forwarded' }])
    expect(t.latest().closeCalls).toEqual([])
  })

  it('unknown message types are ignored, even before ready: no close, no reconnect', () => {
    const t = connectionSetup()
    t.connection.start()
    t.latest().send({ type: 'hello', version: 2 })
    t.latest().send(READY_AFTER_OPENING_OVER)
    t.latest().send({ type: 'heartbeat' })
    expect(t.errors.map((e) => [e.error.kind, e.disposition])).toEqual([
      ['unknown-type', 'forwarded'],
      ['unknown-type', 'forwarded'],
    ])
    expect(t.sockets).toHaveLength(1)
    expect(t.latest().closeCalls).toEqual([])
    expect(t.connection.status).toEqual({ kind: 'live' })
  })

  it('restart() does nothing while a reconnect is pending (the backoff is kept)', () => {
    const t = connectionSetup()
    t.connection.start()
    t.latest().serverClose(1006)
    t.connection.restart()
    expect(t.sockets).toHaveLength(1)
    expect(vi.getTimerCount()).toBe(1)
  })

  it('failWithProtocolError stops for good until retry()', () => {
    const t = connectionSetup()
    t.connection.start()
    t.latest().send(READY_AFTER_OPENING_OVER)
    t.connection.failWithProtocolError({ kind: 'invalid-message', message: 'unreadable ball' })
    expect(t.connection.status).toMatchObject({ kind: 'stopped', reason: 'protocol-error', protocolError: { message: 'unreadable ball' } })
    expect(t.sockets[0]!.closeCalls).toEqual([{ code: 1000, reason: 'protocol error' }])
    vi.runAllTimers()
    expect(t.sockets).toHaveLength(1)
    t.connection.retry()
    expect(t.sockets).toHaveLength(2)
  })
})

// ---------------------------------------------------------------------------
// Session level
// ---------------------------------------------------------------------------

interface HistoryRequest {
  since: number
  signal: AbortSignal
  resolve: (balls: BallEvent[]) => void
  reject: (error: unknown) => void
}

function sessionSetup(overrides: Partial<LiveMatchSessionOptions> = {}) {
  const recorder = socketRecorder()
  const requests: HistoryRequest[] = []
  const fetchHistory = vi.fn<FetchHistory>(
    (_matchId, { since, signal }) => new Promise<BallEvent[]>((resolve, reject) => requests.push({ since, signal, resolve, reject })),
  )
  const session = new LiveMatchSession({
    match: parseMatch(summaryPayloadAfter(ball(2)), 'summary'),
    wsBaseUrl: 'ws://localhost:5173',
    fetchHistory,
    createSocket: recorder.createSocket,
    network: null,
    random: () => 1,
    ...overrides,
  })
  return { session, requests, fetchHistory, ...recorder }
}

const flush = () => vi.advanceTimersByTimeAsync(0)

function liveOf(session: LiveMatchSession): LiveMatch {
  const state = session.getState().live
  if (state.phase !== 'live') throw new Error(`expected live, got ${state.phase}`)
  return state.live
}

async function hydrated(overrides: Partial<LiveMatchSessionOptions> = {}) {
  const t = sessionSetup(overrides)
  t.session.start()
  await flush()
  t.latest().open()
  t.latest().send(READY_AFTER_OPENING_OVER)
  t.requests[0]!.resolve(range(1, 8))
  await flush()
  return t
}

describe('unreadable frames trigger verification from the cursor', () => {
  it('a malformed ball with no next ball is found by verification and applied', async () => {
    const t = await hydrated()
    t.latest().send(truncated(9))
    expect(t.session.getState().recovery).toEqual({ kind: 'verifying', since: 8 })
    expect(t.requests.at(-1)).toMatchObject({ since: 8 })
    expect(liveOf(t.session).sync).toEqual({ kind: 'in-sync' }) // nothing is known to be missing yet
    t.requests.at(-1)!.resolve([ball(9)])
    await flush()
    expect(liveOf(t.session)).toMatchObject({ cursor: 9, sync: { kind: 'in-sync' } })
    expect(t.session.getState().recovery).toEqual({ kind: 'idle' })
  })

  it('a malformed frame that was not a ball: verification finds nothing and keeps the state', async () => {
    const t = await hydrated()
    const before = liveOf(t.session)
    t.latest().sendRaw(new ArrayBuffer(4))
    expect(t.session.getState().recovery).toMatchObject({ kind: 'verifying', since: 8 })
    t.requests.at(-1)!.resolve([])
    await flush()
    expect(liveOf(t.session)).toBe(before) // no gap was ever recorded
    expect(t.session.getState().recovery).toEqual({ kind: 'idle' }) // not counted as a failure
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a message without a string type is verified too', async () => {
    const t = await hydrated()
    t.latest().send({ type: 42 })
    expect(t.session.getState().recovery).toMatchObject({ kind: 'verifying' })
  })

  it('a failed verification is retried with backoff, still not marking a gap', async () => {
    const t = await hydrated()
    t.latest().send(truncated(9))
    t.requests.at(-1)!.reject(new TypeError('Failed to fetch'))
    await flush()
    expect(t.session.getState().recovery).toMatchObject({ kind: 'waiting', mode: 'verify', failures: 1 })
    expect(liveOf(t.session).sync.kind).toBe('in-sync')
    await vi.advanceTimersByTimeAsync(500)
    expect(t.session.getState().recovery).toMatchObject({ kind: 'verifying', since: 8 })
  })

  it('an unreadable frame during hydration is verified right after it', async () => {
    const t = sessionSetup()
    t.session.start()
    await flush()
    t.latest().send(READY_AFTER_OPENING_OVER)
    t.latest().send(truncated(9))
    expect(t.requests).toHaveLength(1)
    t.requests[0]!.resolve(range(1, 8))
    await flush()
    expect(t.session.getState().recovery).toMatchObject({ kind: 'verifying', since: 8 })
  })

  it('unknown message types change nothing and request nothing', async () => {
    const t = await hydrated()
    const before = t.session.getState().live
    t.latest().send({ type: 'heartbeat' })
    expect(t.session.getState().live).toBe(before)
    expect(t.session.getState().lastProtocolError).toMatchObject({ kind: 'unknown-type' })
    expect(t.fetchHistory).toHaveBeenCalledTimes(1)
    expect(t.session.getState().recovery).toEqual({ kind: 'idle' })
  })
})

describe('invalid balls with a readable seq', () => {
  it('mark the gap at once and start recovery', async () => {
    const t = await hydrated()
    t.latest().send(invalidBall(9))
    expect(liveOf(t.session)).toMatchObject({ cursor: 8, sync: { kind: 'gap', missingFromSeq: 9, latestSeenSeq: 9 } })
    expect(t.session.getState().recovery).toEqual({ kind: 'fetching', since: 8 })
    t.requests.at(-1)!.resolve([ball(9)]) // the history endpoint serves it fine
    await flush()
    expect(liveOf(t.session)).toMatchObject({ cursor: 9, sync: { kind: 'in-sync' } })
  })

  it('an invalid ball without a readable seq is verified instead', async () => {
    const t = await hydrated()
    t.latest().send({ ...invalidBall(9), seq: 'nine' })
    expect(liveOf(t.session).sync.kind).toBe('in-sync')
    expect(t.session.getState().recovery).toMatchObject({ kind: 'verifying' })
  })

  it('during hydration, the seq is marked missing once the state exists', async () => {
    const t = sessionSetup()
    t.session.start()
    await flush()
    t.latest().send(READY_AFTER_OPENING_OVER)
    t.latest().send(invalidBall(9))
    t.requests[0]!.resolve(range(1, 8))
    await flush()
    expect(liveOf(t.session).sync).toEqual({ kind: 'gap', missingFromSeq: 9, latestSeenSeq: 9 })
    expect(t.session.getState().recovery).toEqual({ kind: 'fetching', since: 8 })
  })
})

describe('terminal failure for a ball that can never be read', () => {
  const unreadable = () => new ApiError({ kind: 'invalid-response', message: 'Unexpected response: response.balls[0].totalRuns must equal runsBat + extraRuns', retryable: false })

  it('two unreadable history responses at the same cursor stop everything', async () => {
    const t = await hydrated()
    t.latest().send(invalidBall(9))
    t.requests.at(-1)!.reject(unreadable())
    await flush()
    expect(t.session.getState().recovery).toMatchObject({ kind: 'waiting', failures: 1 })
    await vi.runOnlyPendingTimersAsync()
    t.requests.at(-1)!.reject(unreadable())
    await flush()

    expect(t.session.getState().recovery).toMatchObject({ kind: 'failed' })
    expect(t.session.getState().connection).toMatchObject({ kind: 'stopped', reason: 'protocol-error' })
    expect(liveOf(t.session).sync.kind).toBe('gap') // never reported in sync
    const sockets = t.sockets.length
    const requests = t.fetchHistory.mock.calls.length
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(t.sockets).toHaveLength(sockets)
    expect(t.fetchHistory).toHaveBeenCalledTimes(requests)
    expect(vi.getTimerCount()).toBe(0)
  })

  it(`the same invalid ball replayed ${MAX_INVALID_BALLS_AT_CURSOR} times at one cursor stops the cycle, even with the history endpoint down`, async () => {
    const t = await hydrated({ recoveryPolicy: { maxAttempts: 1 } })
    for (let cycle = 1; cycle <= MAX_INVALID_BALLS_AT_CURSOR; cycle += 1) {
      t.latest().send(invalidBall(9))
      if (cycle === MAX_INVALID_BALLS_AT_CURSOR) break
      t.requests.at(-1)!.reject(new TypeError('Failed to fetch')) // history down: fall back to a socket replay
      await flush()
      expect(t.latest().params.get('since')).toBe('8')
      t.latest().open()
    }
    expect(t.session.getState().recovery).toMatchObject({ kind: 'failed' })
    expect(t.session.getState().connection).toMatchObject({ kind: 'stopped', reason: 'protocol-error' })
    expect(t.sockets).toHaveLength(MAX_INVALID_BALLS_AT_CURSOR)
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(t.sockets).toHaveLength(MAX_INVALID_BALLS_AT_CURSOR)
  })

  it('network errors, timeouts and retryable HTTP errors are never terminal', async () => {
    const t = await hydrated()
    t.latest().send(ball(11))
    const errors = [
      new TypeError('Failed to fetch'),
      new ApiError({ kind: 'http', status: 503, message: 'busy', retryable: true, retryAfterMs: 5_000 }),
      new ApiError({ kind: 'invalid-response', message: 'truncated', retryable: true }),
      new ApiError({ kind: 'network', message: 'reset', retryable: true }),
    ]
    for (const error of errors) {
      t.requests.at(-1)!.reject(error)
      await flush()
      await vi.runOnlyPendingTimersAsync()
    }
    expect(t.session.getState().recovery.kind).not.toBe('failed')
    expect(t.session.getState().connection.kind).not.toBe('stopped')
    t.requests.at(-1)!.resolve(range(9, 11))
    await flush()
    expect(liveOf(t.session).sync).toEqual({ kind: 'in-sync' })
  })

  it('retry() after a terminal failure starts again', async () => {
    const t = await hydrated()
    t.latest().send(invalidBall(9))
    t.requests.at(-1)!.reject(unreadable())
    await flush()
    await vi.runOnlyPendingTimersAsync()
    t.requests.at(-1)!.reject(unreadable())
    await flush()
    t.session.retry()
    expect(t.session.getState().recovery).toEqual({ kind: 'idle' })
    expect(t.latest().params.get('since')).toBe('8')
    t.latest().send(ball(9))
    t.latest().send(resumedMessage(8, 9))
    expect(liveOf(t.session)).toMatchObject({ cursor: 9, sync: { kind: 'in-sync' } })
  })
})

describe('request timeouts', () => {
  it('a hanging initial history request times out and falls back to an empty feed at the snapshot', async () => {
    const t = sessionSetup()
    t.session.start()
    await flush()
    t.latest().send(READY_AFTER_OPENING_OVER)
    t.latest().send(ball(9))
    await vi.advanceTimersByTimeAsync(DEFAULT_REQUEST_TIMEOUT_MS - 1)
    expect(t.session.getState().live.phase).toBe('empty')
    await vi.advanceTimersByTimeAsync(1)

    expect(t.requests[0]!.signal.aborted).toBe(true)
    const state = t.session.getState()
    expect(state.history).toMatchObject({ kind: 'failed', error: expect.any(HistoryTimeoutError) })
    expect(liveOf(t.session)).toMatchObject({ cursor: 9, score: { runs: 12, wickets: 1 }, recentBalls: [ball(9)], sync: { kind: 'in-sync' } })

    t.latest().send(ball(10)) // live events continue
    expect(liveOf(t.session).cursor).toBe(10)
  })

  it('a late history response after the timeout is ignored', async () => {
    const t = sessionSetup()
    t.session.start()
    await flush()
    t.latest().send(READY_AFTER_OPENING_OVER)
    await vi.advanceTimersByTimeAsync(DEFAULT_REQUEST_TIMEOUT_MS)
    const after = t.session.getState()
    t.requests[0]!.resolve(range(1, 8))
    await flush()
    expect(t.session.getState()).toBe(after)
    expect(t.session.getState().history.kind).toBe('failed')
  })

  it('a hanging recovery request times out, keeps the gap, and retries with backoff', async () => {
    const t = await hydrated({ requestTimeoutMs: 5_000 })
    t.latest().send(ball(11))
    const first = t.requests.at(-1)!
    await vi.advanceTimersByTimeAsync(5_000)
    expect(first.signal.aborted).toBe(true)
    expect(t.session.getState().recovery).toMatchObject({ kind: 'waiting', mode: 'gap', failures: 1, lastError: expect.any(HistoryTimeoutError) })
    expect(liveOf(t.session).sync).toEqual({ kind: 'gap', missingFromSeq: 9, latestSeenSeq: 11 })

    await vi.advanceTimersByTimeAsync(500)
    expect(t.requests).toHaveLength(3)
    first.resolve(range(9, 11)) // late: ignored
    await flush()
    expect(liveOf(t.session).cursor).toBe(8)
    t.requests.at(-1)!.resolve(range(9, 11))
    await flush()
    expect(liveOf(t.session)).toMatchObject({ cursor: 11, sync: { kind: 'in-sync' } })
  })
})

describe('notifications and recovery status', () => {
  it('fallback hydration notifies subscribers exactly once, never exposing hydration-failed', async () => {
    const t = sessionSetup()
    t.session.start()
    await flush()
    t.latest().send(READY_AFTER_OPENING_OVER)
    const phases: string[] = []
    t.session.subscribe(() => phases.push(t.session.getState().live.phase))
    t.requests[0]!.resolve([]) // inconsistent with lastSeq 8: hydration fails, then falls back
    await flush()
    expect(phases).toEqual(['live'])
    expect(t.session.getState().history).toMatchObject({ kind: 'failed', error: { kind: 'history-incomplete' } })
  })

  it('a successful hydration with buffered balls also notifies once', async () => {
    const t = sessionSetup()
    t.session.start()
    await flush()
    t.latest().send(READY_AFTER_OPENING_OVER)
    t.latest().send(ball(9))
    t.latest().send(ball(10))
    const listener = vi.fn()
    t.session.subscribe(listener)
    t.requests[0]!.resolve(range(1, 8))
    await flush()
    expect(listener).toHaveBeenCalledTimes(1)
    expect(liveOf(t.session).cursor).toBe(10)
  })

  it('when the socket replay closes the gap, the in-flight recovery is cancelled and the status is idle', async () => {
    const t = await hydrated()
    t.latest().send(ball(11))
    const recovery = t.requests.at(-1)!
    expect(t.session.getState().recovery).toMatchObject({ kind: 'fetching' })
    t.latest().serverClose(1006)
    vi.advanceTimersByTime(1_000) // the reconnect only (the request's timeout is far later)
    for (const replayed of range(9, 11)) t.latest().send(replayed)
    expect(recovery.signal.aborted).toBe(true)
    expect(t.session.getState().recovery).toEqual({ kind: 'idle' })
    t.latest().send(resumedMessage(8, 11))
    recovery.resolve(range(9, 11))
    await flush()
    expect(liveOf(t.session)).toMatchObject({ cursor: 11, sync: { kind: 'in-sync' } })
    expect(t.session.getState().recovery).toEqual({ kind: 'idle' })
  })

  it('a recovery waiting to retry is cancelled when live balls close the gap', async () => {
    const t = await hydrated({ recoveryPolicy: { initialDelayMs: 5_000, maxDelayMs: 10_000 } })
    t.latest().send(ball(10))
    t.requests.at(-1)!.reject(new TypeError('Failed to fetch'))
    await flush()
    expect(t.session.getState().recovery).toMatchObject({ kind: 'waiting' })
    t.latest().serverClose(1006)
    vi.advanceTimersByTime(1_000) // the reconnect fires first (the recovery waits 5 s)
    expect(vi.getTimerCount()).toBe(1)
    t.latest().send(ball(9))
    t.latest().send(ball(10))
    expect(t.session.getState().recovery).toEqual({ kind: 'idle' })
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('no state updates after disposal', () => {
  it('pending timeouts, verifications and late responses change nothing', async () => {
    const t = await hydrated()
    t.latest().send(truncated(9))
    const verification = t.requests.at(-1)!
    const listener = vi.fn()
    t.session.subscribe(listener)
    t.session.dispose()
    expect(verification.signal.aborted).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
    const frozen = t.session.getState()
    verification.resolve([ball(9)])
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(t.session.getState()).toBe(frozen)
    expect(listener).not.toHaveBeenCalled()
  })

  it('dispose during a hydration timeout window leaves no timer and no update', async () => {
    const t = sessionSetup()
    t.session.start()
    await flush()
    t.latest().send(READY_AFTER_OPENING_OVER)
    t.session.dispose()
    expect(vi.getTimerCount()).toBe(0)
    const frozen = t.session.getState()
    await vi.advanceTimersByTimeAsync(DEFAULT_REQUEST_TIMEOUT_MS * 2)
    expect(t.session.getState()).toBe(frozen)
  })
})
