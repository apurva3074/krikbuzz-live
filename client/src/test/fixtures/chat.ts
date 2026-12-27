/** Test doubles for the chat feature. */
import { vi } from 'vitest'
import type { ChatApi, ChatPage, ChatPageRequest } from '../../features/chat/chat.api'
import type { ChatListener } from '../../features/live-match/hooks/liveSessionStore'
import type { ChatMessageView } from '../../features/live-match/live/protocol'

export function chatMessage(seq: number, overrides: Partial<ChatMessageView> = {}): ChatMessageView {
  return {
    id: `msg-${seq}`,
    matchId: 'demo',
    seq,
    text: `Message ${seq}`,
    createdAt: new Date(Date.UTC(2026, 11, 28, 9, 0, seq)).toISOString(),
    user: { id: seq % 2 ? 'user-ben' : 'user-asha', name: seq % 2 ? 'Ben' : 'Asha' },
    ...overrides,
  }
}

export const range = (from: number, to: number) => Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => chatMessage(from + i))

/**
 * A fake chat API over an in-memory list of committed messages: `page`
 * answers like the server (latest / before / after, ascending, hasMore).
 */
export function fakeChatApi(initial: ChatMessageView[] = []) {
  const state = { messages: [...initial], hidden: new Set<number>(), pageSize: 50 }
  const visible = () => state.messages.filter((m) => !state.hidden.has(m.seq)).sort((a, b) => a.seq - b.seq)
  const page = vi.fn<ChatApi['page']>(async (_matchId, request: ChatPageRequest): Promise<ChatPage> => {
    const limit = request.limit ?? state.pageSize
    if (request.after !== undefined) {
      const newer = visible().filter((m) => m.seq > request.after!)
      return { messages: newer.slice(0, limit), hasMore: newer.length > limit }
    }
    const older = request.before === undefined ? visible() : visible().filter((m) => m.seq < request.before!)
    return { messages: older.slice(-limit), hasMore: older.length > limit }
  })
  const send = vi.fn<ChatApi['send']>(async (_matchId, text) => {
    const message = chatMessage(state.messages.length + 1, { text, user: { id: 'user-asha', name: 'Asha' } })
    state.messages.push(message)
    return message
  })
  return { state, page, send, api: { page, send } satisfies ChatApi }
}

/** A subscribeChat whose messages the test emits. */
export function chatChannel() {
  const listeners = new Set<ChatListener>()
  return {
    subscribe: (listener: ChatListener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    emit: (message: ChatMessageView) => {
      for (const listener of [...listeners]) listener({ type: 'chat', matchId: message.matchId, message })
    },
  }
}
