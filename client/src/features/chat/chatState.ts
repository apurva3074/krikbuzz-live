/**
 * Chat state for one match: a pure reducer (no I/O), so ordering,
 * de-duplication and gap recovery are testable on their own.
 *
 * - Only messages sent after the viewer joined are shown: the first page
 *   only tells where "now" is (its highest seq becomes the cursor); its
 *   messages, and anything older, are never shown.
 * - Messages are kept unique by `seq` and in ascending `seq` order, whether
 *   they come from the socket, recovery or the send response.
 * - `cursor`: every message up to this seq is known (a hidden, moderated
 *   message leaves a hole the server never fills; see `recovered`).
 * - A socket message more than one past the cursor means something was
 *   missed (the server drops chat for a subscriber that is catching up):
 *   `recoveryRequests` is bumped and the hook fetches `?after=<cursor>`.
 */
import type { ChatMessageView } from '../live-match/live/protocol'
import type { ChatPage } from './chat.api'

export interface ChatState {
  phase: 'loading' | 'ready' | 'error'
  error: unknown | null
  messages: ChatMessageView[]
  cursor: number
  /** Socket messages that arrived before the first page. */
  pending: ChatMessageView[]
  /** Bumped whenever messages after the cursor must be fetched. */
  recoveryRequests: number
}

export type ChatAction =
  | { type: 'loading' }
  | { type: 'loaded'; page: ChatPage }
  | { type: 'loadFailed'; error: unknown }
  | { type: 'live'; message: ChatMessageView }
  | { type: 'recovered'; page: ChatPage; after: number }

export const MAX_PENDING = 500
/** Most messages kept; the oldest are dropped. */
export const MAX_KEPT = 1_000

export const initialChatState: ChatState = { phase: 'loading', error: null, messages: [], cursor: 0, pending: [], recoveryRequests: 0 }

export function mergeMessages(current: readonly ChatMessageView[], incoming: readonly ChatMessageView[]): ChatMessageView[] {
  if (incoming.length === 0) return current as ChatMessageView[]
  const bySeq = new Map(current.map((m) => [m.seq, m]))
  for (const m of incoming) if (!bySeq.has(m.seq)) bySeq.set(m.seq, m)
  const merged = [...bySeq.values()].sort((a, b) => a.seq - b.seq)
  return merged.length > MAX_KEPT ? merged.slice(merged.length - MAX_KEPT) : merged
}

const maxSeq = (messages: readonly ChatMessageView[], fallback: number) => messages.reduce((max, m) => Math.max(max, m.seq), fallback)

/** The cursor moved as far as the known messages are contiguous. */
function advance(cursor: number, messages: readonly ChatMessageView[]): number {
  const seqs = new Set(messages.map((m) => m.seq))
  let next = cursor
  while (seqs.has(next + 1)) next += 1
  return next
}

function applyLive(state: ChatState, message: ChatMessageView): ChatState {
  if (state.messages.some((m) => m.seq === message.seq)) return state // duplicate
  const messages = mergeMessages(state.messages, [message])
  if (message.seq <= state.cursor + 1) return { ...state, messages, cursor: advance(Math.max(state.cursor, message.seq), messages) }
  return { ...state, messages, recoveryRequests: state.recoveryRequests + 1 } // a gap: fetch what is missing
}

export function chatReducer(state: ChatState, action: ChatAction): ChatState {
  switch (action.type) {
    case 'loading':
      return { ...state, phase: 'loading', error: null }
    case 'loaded': {
      // The join point: messages up to the latest page's highest seq were sent
      // before the viewer joined, so they are skipped, never shown.
      const cursor = maxSeq(action.page.messages, state.cursor)
      let next: ChatState = { ...state, phase: 'ready', error: null, cursor, pending: [] }
      for (const message of state.pending) next = applyLive(next, message)
      return next
    }
    case 'loadFailed':
      return { ...state, phase: 'error', error: action.error }
    case 'live':
      if (state.phase !== 'ready') return { ...state, pending: [...state.pending, action.message].slice(-MAX_PENDING) }
      // At or below the cursor and not shown: sent before the viewer joined (a replay), or hidden.
      if (action.message.seq <= state.cursor && !state.messages.some((m) => m.seq === action.message.seq)) return state
      return applyLive(state, action.message)
    case 'recovered': {
      const messages = mergeMessages(state.messages, action.page.messages)
      const fetchedTo = maxSeq(action.page.messages, action.after)
      if (action.page.hasMore) {
        // More to fetch: known up to the page's end, then ask again.
        return { ...state, messages, cursor: Math.max(state.cursor, advance(fetchedTo, messages)), recoveryRequests: state.recoveryRequests + 1 }
      }
      // Complete up to now: a seq still missing below a known one is a hidden message (seq follows commit order).
      return { ...state, messages, cursor: Math.max(state.cursor, maxSeq(messages, fetchedTo)) }
    }
  }
}
