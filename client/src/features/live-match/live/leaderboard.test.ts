import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FakeNetwork, READY_AFTER_OPENING_OVER, socketRecorder } from '../../../test/fixtures/live'
import { leaderboardMessage } from '../../../test/fixtures/predictions'
import { DEMO_MATCH, FakeLiveSession } from '../../../test/fixtures/session'
import { LiveSessionStore } from '../hooks/liveSessionStore'
import type { LeaderboardMessage } from './protocol'
import { parseServerMessage } from './protocol'
import { LiveMatchSession } from './session'

const ENTRIES = [{ rank: 1, userId: 'u1', name: 'Asha', points: 10 }]

describe('protocol: leaderboard messages', () => {
  it('parses a valid leaderboard message', () => {
    expect(parseServerMessage(JSON.stringify(leaderboardMessage(16, ENTRIES, 16)))).toEqual({ ok: true, message: leaderboardMessage(16, ENTRIES, 16) })
  })

  it('reports an invalid one as an invalid leaderboard (never as a ball)', () => {
    const parsed = parseServerMessage(JSON.stringify({ type: 'leaderboard', matchId: 'demo', seq: 0, asOfSeq: 1, entries: [] }))
    expect(parsed).toMatchObject({ ok: false, error: { kind: 'invalid-message', messageType: 'leaderboard' } })
    expect(parsed.ok === false && parsed.error.seq).toBeFalsy()
  })
})

describe('LiveMatchSession: leaderboard messages', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  async function connected() {
    const recorder = socketRecorder()
    const session = new LiveMatchSession({
      match: DEMO_MATCH,
      wsBaseUrl: 'ws://localhost:5173',
      fetchHistory: () => new Promise(() => {}),
      createSocket: recorder.createSocket,
      network: new FakeNetwork(),
      random: () => 1,
    })
    const received: LeaderboardMessage[] = []
    session.subscribeLeaderboard((message) => received.push(message))
    session.start()
    await vi.advanceTimersByTimeAsync(0)
    recorder.latest().open()
    return { session, received, socket: recorder.latest(), recorder }
  }

  it('forwards leaderboards after ready, without touching the live state or the cursor', async () => {
    const { session, received, socket } = await connected()
    socket.send(READY_AFTER_OPENING_OVER)
    const before = session.getState()
    socket.send(leaderboardMessage(8, ENTRIES))
    expect(received).toEqual([leaderboardMessage(8, ENTRIES)])
    expect(session.getState()).toBe(before)
    expect(socket.closeCalls).toEqual([])
  })

  it('ignores a leaderboard before ready (not a protocol violation)', async () => {
    const { session, received, socket } = await connected()
    socket.send(leaderboardMessage(8, ENTRIES))
    expect(received).toEqual([])
    expect(socket.closeCalls).toEqual([])
    expect(session.getState().lastProtocolError).toBeNull()
  })

  it('stops forwarding after dispose', async () => {
    const { session, received, socket } = await connected()
    socket.send(READY_AFTER_OPENING_OVER)
    session.dispose()
    socket.send(leaderboardMessage(8, ENTRIES))
    expect(received).toEqual([])
  })
})

describe('LiveSessionStore: leaderboard messages', () => {
  class LeaderboardSession extends FakeLiveSession {
    readonly leaderboardListeners = new Set<(message: LeaderboardMessage) => void>()
    subscribeLeaderboard(listener: (message: LeaderboardMessage) => void) {
      this.leaderboardListeners.add(listener)
      return () => {
        this.leaderboardListeners.delete(listener)
      }
    }
    emitLeaderboard(message: LeaderboardMessage) {
      for (const listener of [...this.leaderboardListeners]) listener(message)
    }
  }

  it("forwards only the open session's messages, and unsubscribes from a closed one", () => {
    const sessions: LeaderboardSession[] = []
    const store = new LiveSessionStore((match) => {
      const session = new LeaderboardSession(match)
      sessions.push(session)
      return session
    })
    const received: LeaderboardMessage[] = []
    store.subscribeLeaderboard((message) => received.push(message))
    store.open(DEMO_MATCH)
    sessions[0]!.emitLeaderboard(leaderboardMessage(8, ENTRIES))
    store.open(DEMO_MATCH)
    expect(sessions[0]!.leaderboardListeners.size).toBe(0)
    sessions[0]!.emitLeaderboard(leaderboardMessage(9, ENTRIES))
    sessions[1]!.emitLeaderboard(leaderboardMessage(10, ENTRIES))
    sessions[1]!.emitLeaderboard({ ...leaderboardMessage(11, ENTRIES), matchId: 'other' })
    expect(received.map((m) => m.asOfSeq)).toEqual([8, 10])
  })

  it('works with sessions that do not support leaderboards', () => {
    const store = new LiveSessionStore((match) => new FakeLiveSession(match))
    expect(() => store.open(DEMO_MATCH)).not.toThrow()
    expect(() => store.close()).not.toThrow()
  })
})
