import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openingBalls } from '../../../test/fixtures/innings'
import { FakeNetwork, READY_AFTER_OPENING_OVER, resumedMessage, socketRecorder } from '../../../test/fixtures/live'
import { LiveConnection, type ConnectionStatus, type LiveConnectionOptions } from './connection'
import type { ProtocolError, ServerMessage } from './protocol'

const balls = openingBalls()
const ball = (seq: number) => balls[seq - 1]!

function setup(overrides: Partial<LiveConnectionOptions> = {}) {
  const recorder = socketRecorder()
  const network = new FakeNetwork()
  const messages: ServerMessage[] = []
  const errors: ProtocolError[] = []
  const statuses: ConnectionStatus[] = []
  let cursor: number | null = null
  const connection = new LiveConnection({
    matchId: 'demo',
    wsBaseUrl: 'ws://localhost:5173',
    resumeFrom: () => cursor,
    onMessage: (message) => messages.push(message),
    onProtocolError: (error) => errors.push(error),
    onStatus: (status) => statuses.push(status),
    createSocket: recorder.createSocket,
    network,
    random: () => 1, // the backoff cap, for predictable delays
    ...overrides,
  })
  return {
    connection,
    network,
    messages,
    errors,
    statuses,
    ...recorder,
    setCursor: (value: number | null) => {
      cursor = value
    },
  }
}

/** A fresh connection that received `ready`. */
function liveFresh(overrides: Partial<LiveConnectionOptions> = {}) {
  const t = setup(overrides)
  t.connection.start()
  t.latest().open()
  t.latest().send(READY_AFTER_OPENING_OVER)
  return t
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('LiveConnection: connecting', () => {
  it('opens one socket with a fresh URL when there is no cursor', () => {
    const t = setup()
    t.connection.start()
    t.connection.start()
    expect(t.sockets).toHaveLength(1)
    expect(t.latest().url).toBe('ws://localhost:5173/ws?matchId=demo')
    expect(t.connection.status).toEqual({ kind: 'connecting', since: null })
  })

  it('resumes from the cursor with since', () => {
    const t = setup()
    t.setCursor(8)
    t.connection.start()
    expect(t.latest().url).toBe('ws://localhost:5173/ws?matchId=demo&since=8')
    expect(t.latest().params.get('since')).toBe('8')
  })

  it('encodes the match id', () => {
    const t = setup({ matchId: 'cup final' })
    t.connection.start()
    expect(t.latest().params.get('matchId')).toBe('cup final')
    expect(t.latest().url).toContain('matchId=cup%20final')
  })

  it('is syncing once open, and live after ready', () => {
    const t = setup()
    t.connection.start()
    t.latest().open()
    expect(t.connection.status).toEqual({ kind: 'syncing', since: null })
    t.latest().send(READY_AFTER_OPENING_OVER)
    expect(t.connection.status).toEqual({ kind: 'live' })
    expect(t.messages).toEqual([READY_AFTER_OPENING_OVER])
  })
})

describe('LiveConnection: messages', () => {
  it('forwards valid ball events after ready', () => {
    const t = liveFresh()
    t.latest().send(ball(9))
    t.latest().send(ball(10))
    expect(t.messages.slice(1)).toEqual([ball(9), ball(10)])
  })

  it('does not interpret sequence numbers: duplicates and gaps are forwarded for the state to judge', () => {
    const t = liveFresh()
    t.latest().send(ball(9))
    t.latest().send(ball(9))
    t.latest().send(ball(11))
    expect(t.messages.slice(1).map((m) => (m.type === 'ball' ? m.seq : null))).toEqual([9, 9, 11])
  })

  it('reports invalid JSON and keeps the connection', () => {
    const t = liveFresh()
    t.latest().send('{"type":"ball"')
    t.latest().send(ball(9))
    expect(t.errors).toEqual([{ kind: 'malformed-json', message: expect.any(String) }])
    expect(t.messages.at(-1)).toEqual(ball(9))
    expect(t.latest().closeCalls).toEqual([])
  })

  it('reports an invalid message shape without forwarding it', () => {
    const t = liveFresh()
    t.latest().send({ ...ball(9), seq: 'nine' })
    expect(t.errors).toMatchObject([{ kind: 'invalid-message' }])
    expect(t.messages).toHaveLength(1)
  })

  it('reports an unknown message type and carries on', () => {
    const t = liveFresh()
    t.latest().send({ type: 'heartbeat' })
    t.latest().send(ball(9))
    expect(t.errors).toMatchObject([{ kind: 'unknown-type', messageType: 'heartbeat' }])
    expect(t.messages.at(-1)).toEqual(ball(9))
    expect(t.connection.status.kind).toBe('live')
  })

  it('reports a binary frame', () => {
    const t = liveFresh()
    t.latest().sendRaw(new ArrayBuffer(8))
    expect(t.errors).toMatchObject([{ kind: 'binary-frame' }])
  })

  it("treats another match's message as a protocol violation: not forwarded, socket replaced", () => {
    const t = liveFresh()
    t.latest().send({ ...ball(9), matchId: 'other' })
    expect(t.errors).toMatchObject([{ kind: 'unexpected-message', messageType: 'ball' }])
    expect(t.messages).toHaveLength(1)
    expect(t.sockets[0]!.closeCalls).toEqual([{ code: 1000, reason: 'protocol violation' }])
    expect(t.connection.status).toMatchObject({ kind: 'reconnecting', attempt: 1 })
  })

  it.each([
    ['a ball before ready', [ball(9)]],
    ['a second ready', [READY_AFTER_OPENING_OVER, READY_AFTER_OPENING_OVER]],
    ['resumed on a fresh connection', [resumedMessage(8, 8)]],
  ])('reconnects after an out-of-order message on a fresh connection: %s', (_label, sent) => {
    const t = setup()
    t.connection.start()
    for (const message of sent) t.latest().send(message)
    expect(t.errors).toMatchObject([{ kind: 'unexpected-message' }])
    expect(t.messages).toEqual(sent.length === 2 ? [READY_AFTER_OPENING_OVER] : [])
    expect(t.sockets[0]!.closeCalls).toEqual([{ code: 1000, reason: 'protocol violation' }])
    expect(t.connection.status.kind).toBe('reconnecting')
  })

  it('on a resume, forwards the replayed balls, then resumed, then live balls', () => {
    const t = setup()
    t.setCursor(8)
    t.connection.start()
    t.latest().open()
    t.latest().send(ball(9))
    t.latest().send(ball(10))
    expect(t.connection.status).toEqual({ kind: 'syncing', since: 8 })
    t.latest().send(resumedMessage(8, 10))
    expect(t.connection.status).toEqual({ kind: 'live' })
    t.latest().send(ball(11))
    expect(t.messages).toEqual([ball(9), ball(10), resumedMessage(8, 10), ball(11)])
  })

  it('reconnects after ready on a resumed connection, resuming again', () => {
    const t = setup()
    t.setCursor(8)
    t.connection.start()
    t.latest().send(READY_AFTER_OPENING_OVER)
    expect(t.messages).toEqual([])
    expect(t.errors).toMatchObject([{ kind: 'unexpected-message', messageType: 'ready' }])
    vi.runOnlyPendingTimers()
    expect(t.latest().params.get('since')).toBe('8')
  })
})

describe('LiveConnection: reconnection', () => {
  it('reconnects after an unexpected close, with since = the cursor at that time', () => {
    const t = liveFresh()
    t.setCursor(10)
    t.latest().serverClose(1006)
    expect(t.connection.status).toMatchObject({ kind: 'reconnecting', attempt: 1, delayMs: 1_000, waitingForNetwork: false, lastClose: { code: 1006 } })
    vi.advanceTimersByTime(999)
    expect(t.sockets).toHaveLength(1)
    vi.advanceTimersByTime(1)
    expect(t.sockets).toHaveLength(2)
    expect(t.latest().url).toBe('ws://localhost:5173/ws?matchId=demo&since=10')
  })

  it('backs off exponentially while connections keep failing, up to 30 s', () => {
    const t = setup()
    t.connection.start()
    const delays: number[] = []
    for (let i = 0; i < 7; i += 1) {
      t.latest().serverClose(1006) // e.g. a refused upgrade
      const status = t.connection.status
      if (status.kind !== 'reconnecting') throw new Error('expected reconnecting')
      delays.push(status.delayMs)
      vi.advanceTimersByTime(status.delayMs)
    }
    expect(delays).toEqual([1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000])
  })

  it('applies jitter from the random source', () => {
    const t = liveFresh({ random: () => 0.25 })
    t.latest().serverClose(1013)
    expect(t.connection.status).toMatchObject({ kind: 'reconnecting', delayMs: Math.round(250 + 0.25 * (1_000 - 250)) })
  })

  it('starts the backoff over once a connection goes live again', () => {
    const t = liveFresh()
    t.setCursor(8)
    t.latest().serverClose(1006)
    vi.advanceTimersByTime(1_000)
    t.latest().serverClose(1006)
    expect(t.connection.status).toMatchObject({ attempt: 2, delayMs: 2_000 })
    vi.advanceTimersByTime(2_000)
    t.latest().open()
    t.latest().send(resumedMessage(8, 8))
    t.latest().serverClose(1001)
    expect(t.connection.status).toMatchObject({ kind: 'reconnecting', attempt: 1, delayMs: 1_000 })
  })

  it('gives up after the maximum number of attempts, with no timer left', () => {
    const t = setup({ policy: { maxAttempts: 3 } })
    t.connection.start()
    for (let i = 0; i < 3; i += 1) {
      t.latest().serverClose(1006)
      vi.runOnlyPendingTimers()
    }
    t.latest().serverClose(1006)
    expect(t.connection.status).toMatchObject({ kind: 'stopped', reason: 'retries-exhausted', lastClose: { code: 1006 } })
    expect(t.sockets).toHaveLength(4)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('can be retried after giving up', () => {
    const t = setup({ policy: { maxAttempts: 0 } })
    t.connection.start()
    t.latest().serverClose(1006)
    expect(t.connection.status).toMatchObject({ kind: 'stopped', reason: 'retries-exhausted' })
    t.connection.retry()
    expect(t.sockets).toHaveLength(2)
  })

  it.each([1001, 1006, 1013, 4401, 4408, 4429])('resumes with since after %i', (code) => {
    const t = liveFresh()
    t.setCursor(9)
    t.latest().serverClose(code)
    vi.runOnlyPendingTimers()
    expect(t.latest().params.get('since')).toBe('9')
  })

  it('reconnects without since after 4409, then resumes again once live', () => {
    const t = liveFresh()
    t.setCursor(500)
    t.latest().serverClose(4409, 'since is ahead of the match history')
    vi.runOnlyPendingTimers()
    expect(t.latest().params.has('since')).toBe(false)
    t.latest().serverClose(1006) // still fresh until a connection goes live
    vi.runOnlyPendingTimers()
    expect(t.latest().params.has('since')).toBe(false)
    t.latest().send(READY_AFTER_OPENING_OVER)
    t.setCursor(8)
    t.latest().serverClose(1006)
    vi.runOnlyPendingTimers()
    expect(t.latest().params.get('since')).toBe('8')
  })

  it('after three 1011s resuming from the same since, reconnects fresh', () => {
    const t = setup()
    t.setCursor(8)
    t.connection.start()
    t.latest().serverClose(1011)
    vi.runOnlyPendingTimers()
    expect(t.latest().params.get('since')).toBe('8')
    t.latest().serverClose(1011)
    vi.runOnlyPendingTimers()
    expect(t.latest().params.get('since')).toBe('8')
    t.latest().serverClose(1011)
    vi.runOnlyPendingTimers()
    expect(t.latest().params.has('since')).toBe(false)
  })

  it('counts 1011s per since: a moved cursor or a successful connection starts the count over', () => {
    const t = liveFresh()
    t.setCursor(8)
    t.latest().serverClose(1011)
    vi.runOnlyPendingTimers()
    t.latest().serverClose(1011)
    vi.runOnlyPendingTimers()
    t.latest().send(resumedMessage(8, 8)) // live again
    t.latest().serverClose(1011)
    vi.runOnlyPendingTimers()
    t.latest().serverClose(1011)
    vi.runOnlyPendingTimers()
    expect(t.latest().params.get('since')).toBe('8')
  })

  it.each([
    [4404, 'match-not-found'],
    [4400, 'client-error'],
    [1009, 'client-error'],
  ])('does not reconnect after %i', (code, reason) => {
    const t = liveFresh()
    t.latest().serverClose(code)
    expect(t.connection.status).toMatchObject({ kind: 'stopped', reason, lastClose: { code } })
    vi.runAllTimers()
    expect(t.sockets).toHaveLength(1)
  })

  it('treats a socket that cannot be created like a lost connection', () => {
    let calls = 0
    const t = setup({
      createSocket: (url) => {
        calls += 1
        if (calls === 1) throw new SyntaxError('invalid url')
        return socketRecorder().createSocket(url)
      },
    })
    t.connection.start()
    expect(t.connection.status).toMatchObject({ kind: 'reconnecting', lastClose: { code: 1006 } })
    vi.runOnlyPendingTimers()
    expect(calls).toBe(2)
  })
})

describe('LiveConnection: network', () => {
  it('waits for the network instead of spending attempts while offline', () => {
    const t = liveFresh()
    t.network.goOffline()
    t.latest().serverClose(1006)
    expect(t.connection.status).toMatchObject({ kind: 'reconnecting', waitingForNetwork: true })
    expect(vi.getTimerCount()).toBe(0)
    t.network.goOnline()
    expect(t.sockets).toHaveLength(2)
  })

  it('reconnects at once when the network comes back during a backoff', () => {
    const t = liveFresh()
    t.latest().serverClose(1006)
    expect(vi.getTimerCount()).toBe(1)
    t.network.goOnline()
    expect(t.sockets).toHaveLength(2)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('ignores online events while connected', () => {
    const t = liveFresh()
    t.network.goOnline()
    expect(t.sockets).toHaveLength(1)
  })
})

describe('LiveConnection: disconnect and stale callbacks', () => {
  it('intentional disconnect closes the socket with 1000 and never reconnects', () => {
    const t = liveFresh()
    const socket = t.latest()
    t.connection.stop()
    expect(socket.closeCalls).toEqual([{ code: 1000, reason: 'client disconnect' }])
    expect(socket.detached).toBe(true)
    expect(t.connection.status).toEqual({ kind: 'stopped', reason: 'disconnected', lastClose: null })
    vi.runAllTimers()
    expect(t.sockets).toHaveLength(1)
    expect(t.network.listenerCount).toBe(0)
  })

  it('disconnect during a backoff cancels the pending retry', () => {
    const t = liveFresh()
    t.latest().serverClose(1006)
    expect(vi.getTimerCount()).toBe(1)
    t.connection.stop()
    expect(vi.getTimerCount()).toBe(0)
    t.network.goOnline()
    vi.runAllTimers()
    expect(t.sockets).toHaveLength(1)
  })

  it('ignores messages and closes from a socket after disconnect', () => {
    const t = liveFresh()
    const socket = t.latest()
    const onmessage = socket.onmessage!
    const onclose = socket.onclose!
    t.connection.stop()
    onmessage({ data: JSON.stringify(ball(9)) } as MessageEvent)
    onclose({ code: 1006, reason: '', wasClean: false } as CloseEvent)
    expect(t.messages).toEqual([READY_AFTER_OPENING_OVER])
    expect(t.connection.status.kind).toBe('stopped')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('ignores a replaced socket: restart keeps exactly one connection', () => {
    const t = liveFresh()
    t.setCursor(8)
    const old = t.latest()
    const oldMessage = old.onmessage!
    const oldClose = old.onclose!
    t.connection.restart()
    expect(old.closeCalls).toEqual([{ code: 1000, reason: 'client restart' }])
    expect(t.sockets).toHaveLength(2)
    expect(t.latest().params.get('since')).toBe('8')

    // The old socket's late events (its close handshake, a message in flight) change nothing.
    oldMessage({ data: JSON.stringify(ball(9)) } as MessageEvent)
    oldClose({ code: 1000, reason: '', wasClean: true } as CloseEvent)
    expect(t.messages).toEqual([READY_AFTER_OPENING_OVER])
    expect(t.connection.status).toEqual({ kind: 'connecting', since: 8 })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('never has two live sockets: each reconnect replaces the previous one', () => {
    const t = liveFresh()
    for (let i = 0; i < 3; i += 1) {
      t.latest().serverClose(1006)
      vi.runOnlyPendingTimers()
    }
    const attached = t.sockets.filter((socket) => !socket.detached)
    expect(attached).toEqual([t.latest()])
  })

  it('does not start after stop', () => {
    const t = setup()
    t.connection.stop()
    t.connection.start()
    t.connection.retry()
    expect(t.sockets).toHaveLength(0)
  })
})
