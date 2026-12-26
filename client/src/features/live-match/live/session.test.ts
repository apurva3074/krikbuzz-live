import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../../api/http'
import { parseMatch } from '../../../api/matches.parse'
import type { BallEvent } from '../../../api/types/ball'
import { openingBalls, summaryPayloadAfter } from '../../../test/fixtures/innings'
import { FakeNetwork, READY_AFTER_OPENING_OVER, readyMessage, resumedMessage, socketRecorder } from '../../../test/fixtures/live'
import type { LiveMatch } from '../state/liveMatch.types'
import { LiveMatchSession, type FetchHistory, type LiveMatchSessionOptions } from './session'

// Engine-verified opening scenario: balls 1–11; READY_AFTER_OPENING_OVER is the snapshot after ball 8.
const balls = openingBalls()
const ball = (seq: number) => balls[seq - 1]!
const range = (from: number, to: number) => balls.slice(from - 1, to)

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

interface HistoryRequest {
  matchId: string
  since: number
  signal: AbortSignal
  resolve: (balls: BallEvent[]) => void
  reject: (error: unknown) => void
}

function setup(overrides: Partial<LiveMatchSessionOptions> = {}) {
  const recorder = socketRecorder()
  const network = new FakeNetwork()
  const requests: HistoryRequest[] = []
  const fetchHistory = vi.fn<FetchHistory>((matchId, { since, signal }) => {
    const d = deferred<BallEvent[]>()
    requests.push({ matchId, since, signal, resolve: d.resolve, reject: d.reject })
    return d.promise
  })
  // A summary read before ball 3: older than the snapshot the socket will send.
  const match = parseMatch(summaryPayloadAfter(ball(2)), 'summary')
  const session = new LiveMatchSession({
    match,
    wsBaseUrl: 'ws://localhost:5173',
    fetchHistory,
    createSocket: recorder.createSocket,
    network,
    random: () => 1,
    ...overrides,
  })
  return { session, requests, fetchHistory, network, ...recorder }
}

/** Resolves promises and microtasks (fake timers do not fake them). */
const flush = () => vi.advanceTimersByTimeAsync(0)

function liveOf(session: LiveMatchSession): LiveMatch {
  const state = session.getState().live
  if (state.phase !== 'live') throw new Error(`expected live, got ${state.phase}`)
  return state.live
}

/** Started, received ready after ball 8, and hydrated with history 1–8. */
async function hydrated(overrides: Partial<LiveMatchSessionOptions> = {}) {
  const t = setup(overrides)
  t.session.start()
  await flush()
  t.latest().open()
  t.latest().send(READY_AFTER_OPENING_OVER)
  t.requests[0]!.resolve(range(1, 8))
  await flush()
  return t
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('LiveMatchSession: start and hydration', () => {
  it('opens the socket on the next microtask; dispose before that opens none (StrictMode)', async () => {
    const t = setup()
    t.session.start()
    expect(t.sockets).toHaveLength(0)
    t.session.dispose()
    await flush()
    expect(t.sockets).toHaveLength(0)

    const again = setup()
    again.session.start()
    await flush()
    expect(again.sockets).toHaveLength(1)
    expect(again.latest().url).toBe('ws://localhost:5173/ws?matchId=demo')
  })

  it('hydrates from ready and the recent history: the snapshot score, not the older summary', async () => {
    const t = setup()
    t.session.start()
    await flush()
    t.latest().open()
    t.latest().send(READY_AFTER_OPENING_OVER)
    expect(t.session.getState().history).toEqual({ kind: 'loading', since: 0 })
    expect(t.requests).toMatchObject([{ matchId: 'demo', since: 0 }])
    expect(t.requests[0]!.signal.aborted).toBe(false)

    t.requests[0]!.resolve(range(1, 8))
    await flush()
    expect(liveOf(t.session)).toMatchObject({
      score: { innings: 1, runs: 12, wickets: 0, legalBalls: 6, runRate: 12 },
      crease: { strikerId: 'team1-p02', nonStrikerId: 'team1-p01', bowlerId: null },
      limits: { maxLegalBalls: 120, maxWickets: 10 },
      cursor: 8,
      sync: { kind: 'in-sync' },
    })
    expect(liveOf(t.session).recentBalls.map((b) => b.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
    expect(t.session.getState()).toMatchObject({ history: { kind: 'loaded' }, connection: { kind: 'live' }, recovery: { kind: 'idle' } })
  })

  it('asks for the last 36 deliveries before the snapshot', async () => {
    const t = setup()
    t.session.start()
    await flush()
    t.latest().send(readyMessage({ lastSeq: 100, state: { legalBalls: 90, runs: 80, wickets: 3, dismissedBatterIds: ['a', 'b', 'c'], strikerId: 'team1-p04', nonStrikerId: 'team1-p05', currentBowlerId: null, previousBowlerId: 'team2-p9' } }))
    expect(t.requests[0]!.since).toBe(64)
  })

  it('buffers balls that arrive while the history loads, then applies them in order', async () => {
    const t = setup()
    t.session.start()
    await flush()
    t.latest().send(READY_AFTER_OPENING_OVER)
    t.latest().send(ball(9))
    t.latest().send(ball(10))
    expect(t.session.getState().live.phase).toBe('empty')
    t.requests[0]!.resolve(range(1, 8))
    await flush()
    expect(liveOf(t.session)).toMatchObject({ cursor: 10, sync: { kind: 'in-sync' } })
    expect(t.fetchHistory).toHaveBeenCalledTimes(1)
  })

  it('merges a history that already holds buffered balls without duplicates', async () => {
    const t = setup()
    t.session.start()
    await flush()
    t.latest().send(READY_AFTER_OPENING_OVER)
    t.latest().send(ball(9))
    t.latest().send(ball(10))
    t.latest().send(ball(11))
    t.requests[0]!.resolve(range(1, 10)) // read after balls 9 and 10 were committed
    await flush()
    expect(liveOf(t.session).recentBalls.map((b) => b.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11])
    expect(liveOf(t.session).score).toMatchObject({ runs: 15, wickets: 2, legalBalls: 8 })
  })

  it('keeps the live score when the history request fails, and reports it', async () => {
    const t = setup()
    t.session.start()
    await flush()
    t.latest().send(READY_AFTER_OPENING_OVER)
    const failure = new ApiError({ kind: 'http', status: 503, message: 'busy', retryable: true, retryAfterMs: 5_000 })
    t.requests[0]!.reject(failure)
    await flush()
    expect(t.session.getState().history).toEqual({ kind: 'failed', error: failure })
    expect(liveOf(t.session)).toMatchObject({ cursor: 8, score: { runs: 12 }, recentBalls: [] })
    t.latest().send(ball(9))
    expect(liveOf(t.session)).toMatchObject({ cursor: 9, recentBalls: [ball(9)] })
  })

  it('treats a socket drop during hydration as a fresh start: the old history request is aborted and ignored', async () => {
    const t = setup()
    t.session.start()
    await flush()
    t.latest().send(READY_AFTER_OPENING_OVER)
    const first = t.requests[0]!
    t.latest().serverClose(1006)
    vi.advanceTimersByTime(1_000)
    expect(t.latest().params.has('since')).toBe(false)
    t.latest().send(readyMessage({ ...READY_AFTER_OPENING_OVER, lastSeq: 8, state: READY_AFTER_OPENING_OVER.state }))
    expect(first.signal.aborted).toBe(true)
    first.resolve(range(1, 8))
    await flush()
    expect(t.session.getState().live.phase).toBe('empty')
    t.requests[1]!.resolve(range(1, 8))
    await flush()
    expect(liveOf(t.session).cursor).toBe(8)
  })
})

describe('LiveMatchSession: live events', () => {
  it('applies a valid ball', async () => {
    const t = await hydrated()
    t.latest().send(ball(9))
    expect(liveOf(t.session)).toMatchObject({ cursor: 9, score: { runs: 12, wickets: 1 }, crease: { strikerId: 'team1-p03' } })
  })

  it('ignores a duplicate without a state change or a request', async () => {
    const t = await hydrated()
    const before = t.session.getState()
    t.latest().send(ball(8))
    t.latest().send(ball(3))
    expect(t.session.getState().live).toBe(before.live)
    expect(t.fetchHistory).toHaveBeenCalledTimes(1)
  })

  it('records protocol errors and keeps going', async () => {
    const t = await hydrated()
    t.latest().send('not json')
    expect(t.session.getState().lastProtocolError).toMatchObject({ kind: 'malformed-json' })
    t.latest().send(ball(9))
    expect(liveOf(t.session).cursor).toBe(9)
  })

  it('reconnects with since = the cursor after a lost connection, and goes live on resumed', async () => {
    const t = await hydrated()
    t.latest().send(ball(9))
    t.latest().serverClose(1006)
    expect(t.session.getState().connection).toMatchObject({ kind: 'reconnecting', attempt: 1 })
    vi.advanceTimersByTime(1_000)
    expect(t.latest().params.get('since')).toBe('9')
    t.latest().open()
    t.latest().send(ball(10))
    t.latest().send(resumedMessage(9, 10))
    t.latest().send(ball(11))
    expect(liveOf(t.session)).toMatchObject({ cursor: 11, sync: { kind: 'in-sync' } })
    expect(t.session.getState().connection).toEqual({ kind: 'live' })
  })

  it('a fresh ready at the cursor (after 4409) is applied as a snapshot, with no history request', async () => {
    const t = await hydrated()
    t.latest().serverClose(4409)
    vi.runOnlyPendingTimers()
    expect(t.latest().params.has('since')).toBe(false)
    t.latest().send(READY_AFTER_OPENING_OVER)
    expect(t.fetchHistory).toHaveBeenCalledTimes(1)
    expect(liveOf(t.session).cursor).toBe(8)
  })

  it('a ready behind the cursor (the history was reset) re-hydrates', async () => {
    const t = await hydrated()
    t.latest().serverClose(4409)
    vi.runOnlyPendingTimers()
    t.latest().send(readyMessage({ lastSeq: 2, state: { runs: 1, legalBalls: 2, strikerId: 'team1-p02', nonStrikerId: 'team1-p01', currentBowlerId: 'team2-p11' } }))
    expect(t.requests.at(-1)).toMatchObject({ since: 0 })
    t.requests.at(-1)!.resolve(range(1, 2))
    await flush()
    expect(liveOf(t.session)).toMatchObject({ cursor: 2, score: { runs: 1, legalBalls: 2 } })
  })

  it('after repeated 1011s it reconnects fresh and re-hydrates from the newer snapshot', async () => {
    const t = await hydrated()
    // The first 1011 ends the fresh connection; then three resumes from since=8 fail with 1011.
    for (let i = 0; i < 4; i += 1) {
      expect(t.latest().params.has('since')).toBe(i > 0)
      t.latest().serverClose(1011)
      vi.runOnlyPendingTimers()
    }
    expect(t.latest().params.has('since')).toBe(false)
    t.latest().send(readyMessage({ lastSeq: 11, state: { runs: 15, wickets: 2, legalBalls: 8, dismissedBatterIds: ['team1-p02', 'team1-p01'], strikerId: 'team1-p03', nonStrikerId: 'team1-p04', currentBowlerId: 'team2-p10', previousBowlerId: 'team2-p11' } }))
    expect(t.requests.at(-1)).toMatchObject({ since: 0 })
    t.requests.at(-1)!.resolve(range(1, 11))
    await flush()
    expect(liveOf(t.session)).toMatchObject({ cursor: 11, sync: { kind: 'in-sync' } })
  })

  it('stops after 4404 (e.g. a match with no state yet) and can be retried', async () => {
    const t = setup()
    t.session.start()
    await flush()
    t.latest().serverClose(4404, 'match not found')
    expect(t.session.getState().connection).toMatchObject({ kind: 'stopped', reason: 'match-not-found' })
    vi.runAllTimers()
    expect(t.sockets).toHaveLength(1)
    t.session.retry()
    expect(t.sockets).toHaveLength(2)
  })
})

describe('LiveMatchSession: gap recovery', () => {
  it('fills a gap with getBallHistory(matchId, { since: cursor }) through the reducer', async () => {
    const t = await hydrated()
    t.latest().send(ball(11))
    expect(liveOf(t.session).sync).toEqual({ kind: 'gap', missingFromSeq: 9, latestSeenSeq: 11 })
    expect(t.requests.at(-1)).toMatchObject({ matchId: 'demo', since: 8 })
    expect(t.session.getState().recovery).toEqual({ kind: 'fetching', since: 8 })

    t.requests.at(-1)!.resolve(range(9, 11))
    await flush()
    expect(liveOf(t.session)).toMatchObject({ cursor: 11, sync: { kind: 'in-sync' }, score: { runs: 15, wickets: 2 } })
    expect(t.session.getState().recovery).toEqual({ kind: 'idle' })
  })

  it('runs one recovery at a time, and asks again for balls seen meanwhile', async () => {
    const t = await hydrated()
    t.latest().send(ball(10))
    t.latest().send(ball(11)) // seen during the recovery
    expect(t.fetchHistory).toHaveBeenCalledTimes(2) // hydration + one recovery
    t.requests.at(-1)!.resolve(range(9, 10)) // served before ball 11 was read
    await flush()
    expect(liveOf(t.session)).toMatchObject({ cursor: 10, sync: { kind: 'gap', missingFromSeq: 11, latestSeenSeq: 11 } })
    expect(t.requests.at(-1)).toMatchObject({ since: 10 })
    t.requests.at(-1)!.resolve([ball(11)])
    await flush()
    expect(liveOf(t.session)).toMatchObject({ cursor: 11, sync: { kind: 'in-sync' } })
    expect(t.fetchHistory).toHaveBeenCalledTimes(3)
  })

  it('retries a failed recovery after its Retry-After, never marking the state in sync', async () => {
    const t = await hydrated()
    t.latest().send(ball(11))
    t.requests.at(-1)!.reject(new ApiError({ kind: 'http', status: 503, message: 'busy', retryable: true, retryAfterMs: 5_000 }))
    await flush()
    expect(t.session.getState().recovery).toMatchObject({ kind: 'waiting', delayMs: 5_000, failures: 1 })
    expect(liveOf(t.session).sync.kind).toBe('gap')
    await vi.advanceTimersByTimeAsync(4_999)
    expect(t.fetchHistory).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(t.fetchHistory).toHaveBeenCalledTimes(3)
    t.requests.at(-1)!.resolve(range(9, 11))
    await flush()
    expect(liveOf(t.session).sync).toEqual({ kind: 'in-sync' })
  })

  it('counts a recovery that returns none of the missing balls as a failure', async () => {
    const t = await hydrated()
    t.latest().send(ball(11))
    t.requests.at(-1)!.resolve([])
    await flush()
    expect(liveOf(t.session)).toMatchObject({ cursor: 8, sync: { kind: 'gap' } })
    expect(t.session.getState().recovery).toMatchObject({ kind: 'waiting', failures: 1 })
  })

  it('after too many failed recoveries, reconnects with since = cursor so the replay fills the gap', async () => {
    const t = await hydrated({ recoveryPolicy: { maxAttempts: 2 } })
    t.latest().send(ball(11))
    t.requests.at(-1)!.reject(new TypeError('Failed to fetch'))
    await flush()
    await vi.runOnlyPendingTimersAsync()
    t.requests.at(-1)!.reject(new TypeError('Failed to fetch'))
    await flush()
    expect(t.sockets).toHaveLength(2)
    expect(t.sockets[0]!.closeCalls).toEqual([{ code: 1000, reason: 'client restart' }])
    expect(t.latest().params.get('since')).toBe('8')
    t.latest().open()
    for (const replayed of range(9, 11)) t.latest().send(replayed)
    t.latest().send(resumedMessage(8, 11))
    expect(liveOf(t.session)).toMatchObject({ cursor: 11, sync: { kind: 'in-sync' } })
  })

  it('a resumed past the cursor starts a recovery', async () => {
    const t = await hydrated()
    t.latest().serverClose(1006)
    vi.runOnlyPendingTimers()
    t.latest().send(resumedMessage(8, 10))
    expect(liveOf(t.session).sync).toEqual({ kind: 'gap', missingFromSeq: 9, latestSeenSeq: 10 })
    expect(t.requests.at(-1)).toMatchObject({ since: 8 })
  })
})

describe('LiveMatchSession: disposal, stale callbacks and match switching', () => {
  it('dispose closes the socket, aborts requests, clears timers and stops notifying', async () => {
    const t = await hydrated()
    t.latest().send(ball(11)) // a recovery request is in flight
    const recovery = t.requests.at(-1)!
    const listener = vi.fn()
    t.session.subscribe(listener)
    const socket = t.latest()
    const onmessage = socket.onmessage!

    t.session.dispose()
    expect(socket.closeCalls).toEqual([{ code: 1000, reason: 'client disconnect' }])
    expect(recovery.signal.aborted).toBe(true)
    expect(vi.getTimerCount()).toBe(0)

    const frozen = t.session.getState()
    recovery.resolve(range(9, 11))
    onmessage({ data: JSON.stringify(ball(9)) } as MessageEvent)
    await vi.runAllTimersAsync()
    expect(t.session.getState()).toBe(frozen)
    expect(listener).not.toHaveBeenCalled()
    expect(t.sockets).toHaveLength(1)
  })

  it('dispose during hydration aborts the history request and ignores its result', async () => {
    const t = setup()
    t.session.start()
    await flush()
    t.latest().send(READY_AFTER_OPENING_OVER)
    t.session.dispose()
    expect(t.requests[0]!.signal.aborted).toBe(true)
    t.requests[0]!.resolve(range(1, 8))
    await flush()
    expect(t.session.getState().live.phase).toBe('empty')
  })

  it('dispose during a reconnect wait cancels it', async () => {
    const t = await hydrated()
    t.latest().serverClose(1006)
    expect(vi.getTimerCount()).toBe(1)
    t.session.dispose()
    expect(vi.getTimerCount()).toBe(0)
    await vi.runAllTimersAsync()
    expect(t.sockets).toHaveLength(1)
  })

  it('switching matches: the old session can never update the new one', async () => {
    const a = await hydrated()
    a.latest().send(ball(11))
    const lateRecovery = a.requests.at(-1)!
    const oldSocket = a.latest()
    const oldMessage = oldSocket.onmessage!
    a.session.dispose()

    const bRecorder = socketRecorder()
    const bRequests: HistoryRequest[] = []
    const other = parseMatch({ ...summaryPayloadAfter(ball(2)), id: 'other' }, 'summary')
    const b = new LiveMatchSession({
      match: other,
      wsBaseUrl: 'ws://localhost:5173',
      createSocket: bRecorder.createSocket,
      network: null,
      fetchHistory: (matchId, { since, signal }) => {
        const d = deferred<BallEvent[]>()
        bRequests.push({ matchId, since, signal, resolve: d.resolve, reject: d.reject })
        return d.promise
      },
    })
    b.start()
    await flush()
    expect(bRecorder.latest().url).toBe('ws://localhost:5173/ws?matchId=other')
    bRecorder.latest().send(readyMessage({ lastSeq: 0, matchId: 'other' }))
    bRequests[0]!.resolve([])
    await flush()
    const bState = b.getState()

    lateRecovery.resolve(range(9, 11))
    oldMessage({ data: JSON.stringify(ball(9)) } as MessageEvent)
    await flush()
    expect(b.getState()).toBe(bState)
    expect(b.getState().live).toMatchObject({ phase: 'live', live: { match: { id: 'other' }, cursor: 0 } })
    expect(bRequests.map((r) => r.matchId)).toEqual(['other'])
    b.dispose()
  })

  it('a StrictMode remount leaves exactly one attached socket', async () => {
    const recorder = socketRecorder()
    const make = () =>
      new LiveMatchSession({ match: parseMatch(summaryPayloadAfter(ball(2)), 'summary'), wsBaseUrl: 'ws://h', createSocket: recorder.createSocket, network: null, fetchHistory: () => new Promise(() => {}) })
    const first = make()
    first.start()
    first.dispose() // effect cleanup before the microtask
    const second = make()
    second.start()
    await flush()
    expect(recorder.sockets).toHaveLength(1)
    expect(recorder.sockets.filter((socket) => !socket.detached)).toHaveLength(1)
    second.dispose()
  })

  it('notifies subscribers of changes until they unsubscribe', async () => {
    const t = await hydrated()
    const listener = vi.fn()
    const unsubscribe = t.session.subscribe(listener)
    t.latest().send(ball(9))
    expect(listener).toHaveBeenCalled()
    listener.mockClear()
    unsubscribe()
    t.latest().send(ball(10))
    expect(listener).not.toHaveBeenCalled()
  })
})
