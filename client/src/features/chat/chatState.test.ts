import { describe, expect, it } from 'vitest'
import { chatMessage, range } from '../../test/fixtures/chat'
import { type ChatState, chatReducer, initialChatState, MAX_KEPT } from './chatState'

/** Joined when the latest message was `latest` (0: an empty chat). */
const joined = (latest: number): ChatState =>
  chatReducer(initialChatState, { type: 'loaded', page: { messages: latest > 0 ? [chatMessage(latest)] : [], hasMore: latest > 1 } })
const seqs = (state: ChatState) => state.messages.map((m) => m.seq)

describe('chatReducer', () => {
  it('joins at the latest message: the cursor is its seq and nothing sent before joining is shown', () => {
    const state = joined(5)
    expect(state).toMatchObject({ phase: 'ready', cursor: 5 })
    expect(state.messages).toEqual([])
  })

  it('joins an empty chat at 0', () => {
    expect(joined(0)).toMatchObject({ phase: 'ready', cursor: 0, messages: [] })
  })

  it('appends the next live message and ignores duplicates (socket echo of a sent message, replays)', () => {
    let state = joined(2)
    state = chatReducer(state, { type: 'live', message: chatMessage(3) })
    const again = chatReducer(state, { type: 'live', message: chatMessage(3, { text: 'changed' }) })
    expect(again).toBe(state)
    expect(seqs(state)).toEqual([3])
    expect(state.cursor).toBe(3)
    expect(state.recoveryRequests).toBe(0)
  })

  it('ignores a live message from before joining (a replay)', () => {
    const state = joined(5)
    expect(chatReducer(state, { type: 'live', message: chatMessage(3) })).toBe(state)
  })

  it('detects a gap and asks for recovery, keeping the cursor', () => {
    const state = chatReducer(joined(2), { type: 'live', message: chatMessage(5) })
    expect(state.cursor).toBe(2)
    expect(state.recoveryRequests).toBe(1)
    expect(seqs(state)).toEqual([5])
  })

  it('a recovery fills the gap in order and moves the cursor past it, never reaching before the join point', () => {
    let state = chatReducer(joined(2), { type: 'live', message: chatMessage(5) })
    state = chatReducer(state, { type: 'recovered', after: 2, page: { messages: range(3, 5), hasMore: false } })
    expect(seqs(state)).toEqual([3, 4, 5])
    expect(state.cursor).toBe(5)
  })

  it('keeps recovering while the server has more', () => {
    let state = chatReducer(joined(1), { type: 'live', message: chatMessage(250) })
    state = chatReducer(state, { type: 'recovered', after: 1, page: { messages: range(2, 101), hasMore: true } })
    expect(state.cursor).toBe(101)
    expect(state.recoveryRequests).toBe(2)
    state = chatReducer(state, { type: 'recovered', after: 101, page: { messages: range(102, 250), hasMore: false } })
    expect(state.cursor).toBe(250)
    expect(seqs(state)).toEqual(range(2, 250).map((m) => m.seq))
  })

  it('treats a seq the server never returns as a hidden (moderated) message, not a permanent gap', () => {
    let state = chatReducer(joined(2), { type: 'live', message: chatMessage(4) })
    state = chatReducer(state, { type: 'recovered', after: 2, page: { messages: [chatMessage(4)], hasMore: false } })
    expect(state.cursor).toBe(4)
    state = chatReducer(state, { type: 'live', message: chatMessage(5) })
    expect(state.recoveryRequests).toBe(1) // no new recovery
    expect(seqs(state)).toEqual([4, 5])
  })

  it('keeps live messages that arrive while joining (they were sent after joining), but not the history', () => {
    let state = chatReducer(initialChatState, { type: 'live', message: chatMessage(4) })
    state = chatReducer(state, { type: 'live', message: chatMessage(5) })
    expect(state.messages).toEqual([])
    state = chatReducer(state, { type: 'loaded', page: { messages: [chatMessage(4)], hasMore: true } })
    expect(seqs(state)).toEqual([4, 5])
    expect(state.cursor).toBe(5)
    expect(state.pending).toEqual([])
  })

  it('bounds memory', () => {
    let state = joined(0)
    for (const message of range(1, MAX_KEPT + 20)) state = chatReducer(state, { type: 'live', message })
    expect(state.messages).toHaveLength(MAX_KEPT)
    expect(state.messages[0]!.seq).toBe(21)
  })

  it('records a failed load and can load again', () => {
    let state = chatReducer(initialChatState, { type: 'loadFailed', error: new Error('down') })
    expect(state.phase).toBe('error')
    state = chatReducer(state, { type: 'loading' })
    expect(state).toMatchObject({ phase: 'loading', error: null })
  })
})
