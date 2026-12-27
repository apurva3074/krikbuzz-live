import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chatMessage } from '../../../test/fixtures/chat'
import { FakeNetwork, READY_AFTER_OPENING_OVER, socketRecorder } from '../../../test/fixtures/live'
import { DEMO_MATCH, FakeLiveSession } from '../../../test/fixtures/session'
import { LiveSessionStore } from '../hooks/liveSessionStore'
import { type ChatEvent, parseServerMessage } from './protocol'
import { LiveMatchSession } from './session'

const event = (seq: number, matchId = 'demo'): ChatEvent => ({ type: 'chat', matchId, message: chatMessage(seq, { matchId }) })

describe('protocol: chat messages', () => {
  it('parses a valid chat event', () => {
    expect(parseServerMessage(JSON.stringify(event(3)))).toEqual({ ok: true, message: event(3) })
  })

  it.each([
    ['a mismatched match id', { ...event(3), message: { ...chatMessage(3), matchId: 'other' } }],
    ['seq 0', { ...event(3), message: { ...chatMessage(3), seq: 0 } }],
    ['no sender', { ...event(3), message: { ...chatMessage(3), user: null } }],
  ])('reports %s as an invalid chat message (never as a ball)', (_label, body) => {
    expect(parseServerMessage(JSON.stringify(body))).toMatchObject({ ok: false, error: { kind: 'invalid-message', messageType: 'chat' } })
  })
})

describe('LiveMatchSession: chat messages', () => {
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
    const received: ChatEvent[] = []
    session.subscribeChat((e) => received.push(e))
    session.start()
    await vi.advanceTimersByTimeAsync(0)
    recorder.latest().open()
    return { session, received, socket: recorder.latest() }
  }

  it('forwards chat after ready on the same socket, without touching the live state', async () => {
    const { session, received, socket } = await connected()
    socket.send(READY_AFTER_OPENING_OVER)
    const before = session.getState()
    socket.send(event(1))
    socket.send(event(2))
    expect(received).toEqual([event(1), event(2)])
    expect(session.getState()).toBe(before)
    expect(socket.closeCalls).toEqual([])
  })

  it('ignores chat before ready without a protocol violation', async () => {
    const { session, received, socket } = await connected()
    socket.send(event(1))
    expect(received).toEqual([])
    expect(socket.closeCalls).toEqual([])
    expect(session.getState().lastProtocolError).toBeNull()
  })
})

describe('LiveSessionStore: chat messages', () => {
  class ChatSession extends FakeLiveSession {
    readonly chatListeners = new Set<(e: ChatEvent) => void>()
    subscribeChat(listener: (e: ChatEvent) => void) {
      this.chatListeners.add(listener)
      return () => {
        this.chatListeners.delete(listener)
      }
    }
    emitChat(e: ChatEvent) {
      for (const listener of [...this.chatListeners]) listener(e)
    }
  }

  it("forwards only the open session's chat for its own match", () => {
    const sessions: ChatSession[] = []
    const store = new LiveSessionStore((match) => {
      const s = new ChatSession(match)
      sessions.push(s)
      return s
    })
    const received: number[] = []
    store.subscribeChat((e) => received.push(e.message.seq))
    store.open(DEMO_MATCH)
    sessions[0]!.emitChat(event(1))
    sessions[0]!.emitChat(event(2, 'other'))
    store.open(DEMO_MATCH)
    expect(sessions[0]!.chatListeners.size).toBe(0)
    sessions[0]!.emitChat(event(3))
    sessions[1]!.emitChat(event(4))
    expect(received).toEqual([1, 4])
  })
})
