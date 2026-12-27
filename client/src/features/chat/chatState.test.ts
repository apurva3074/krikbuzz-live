import { describe, expect, it } from 'vitest'
import { chatMessage, range } from '../../test/fixtures/chat'
import { type ChatState, chatReducer, initialChatState, MAX_KEPT } from './chatState'

const loaded = (seqs: number[], hasMore = false): ChatState =>
  chatReducer(initialChatState, { type: 'loaded', page: { messages: seqs.map((s) => chatMessage(s)), hasMore } })
const seqs = (state: ChatState) => state.messages.map((m) => m.seq)

describe('chatReducer', () => {
  it('starts from the latest page: the cursor is its highest seq', () => {
    const state = loaded([3, 4, 5], true)
    expect(state).toMatchObject({ phase: 'ready', cursor: 5, hasOlder: true })
    expect(seqs(state)).toEqual([3, 4, 5])
  })

  it('appends the next live message and ignores duplicates (socket echo of a sent message, replays)', () => {
    let state = loaded([1, 2])
    state = chatReducer(state, { type: 'live', message: chatMessage(3) })
    const again = chatReducer(state, { type: 'live', message: chatMessage(3, { text: 'changed' }) })
    expect(again).toBe(state)
    expect(seqs(state)).toEqual([1, 2, 3])
    expect(state.cursor).toBe(3)
    expect(state.recoveryRequests).toBe(0)
  })

  it('detects a gap and asks for recovery, keeping the cursor', () => {
    const state = chatReducer(loaded([1, 2]), { type: 'live', message: chatMessage(5) })
    expect(state.cursor).toBe(2)
    expect(state.recoveryRequests).toBe(1)
    expect(seqs(state)).toEqual([1, 2, 5])
  })

  it('a recovery fills the gap in order and moves the cursor past it', () => {
    let state = chatReducer(loaded([1, 2]), { type: 'live', message: chatMessage(5) })
    state = chatReducer(state, { type: 'recovered', after: 2, page: { messages: range(3, 5), hasMore: false } })
    expect(seqs(state)).toEqual([1, 2, 3, 4, 5])
    expect(state.cursor).toBe(5)
  })

  it('keeps recovering while the server has more', () => {
    let state = chatReducer(loaded([1]), { type: 'live', message: chatMessage(250) })
    state = chatReducer(state, { type: 'recovered', after: 1, page: { messages: range(2, 101), hasMore: true } })
    expect(state.cursor).toBe(101)
    expect(state.recoveryRequests).toBe(2)
    state = chatReducer(state, { type: 'recovered', after: 101, page: { messages: range(102, 250), hasMore: false } })
    expect(state.cursor).toBe(250)
    expect(seqs(state)).toEqual(range(1, 250).map((m) => m.seq))
  })

  it('treats a seq the server never returns as a hidden (moderated) message, not a permanent gap', () => {
    let state = chatReducer(loaded([1, 2]), { type: 'live', message: chatMessage(4) })
    state = chatReducer(state, { type: 'recovered', after: 2, page: { messages: [chatMessage(4)], hasMore: false } })
    expect(state.cursor).toBe(4)
    state = chatReducer(state, { type: 'live', message: chatMessage(5) })
    expect(state.recoveryRequests).toBe(1) // no new recovery
    expect(seqs(state)).toEqual([1, 2, 4, 5])
  })

  it('holds live messages that arrive before the first page, then applies them', () => {
    let state = chatReducer(initialChatState, { type: 'live', message: chatMessage(4) })
    state = chatReducer(state, { type: 'live', message: chatMessage(5) })
    expect(state.messages).toEqual([])
    state = chatReducer(state, { type: 'loaded', page: { messages: range(1, 4), hasMore: false } })
    expect(seqs(state)).toEqual([1, 2, 3, 4, 5])
    expect(state.cursor).toBe(5)
    expect(state.pending).toEqual([])
  })

  it('merges earlier pages in order', () => {
    const state = chatReducer(loaded([51, 52], true), { type: 'older', page: { messages: range(1, 50), hasMore: false } })
    expect(seqs(state)[0]).toBe(1)
    expect(seqs(state).at(-1)).toBe(52)
    expect(state.hasOlder).toBe(false)
  })

  it('bounds memory', () => {
    const state = loaded(range(1, MAX_KEPT + 20).map((m) => m.seq))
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
