import { httpClient } from '../../api/client'
import type { HttpClient } from '../../api/http'
import { field, readArray, readBoolean, readRecord } from '../../api/validate'
import { type ChatMessageView, parseChatMessageView } from '../live-match/live/protocol'

export const CHAT_MAX_CHARS = 500
export const CHAT_MAX_LINE_BREAKS = 5

export interface ChatPage {
  /** Ascending seq. */
  messages: ChatMessageView[]
  hasMore: boolean
}

export type ChatPageRequest = { before?: number; after?: number; limit?: number }

export function parseChatPage(data: unknown): ChatPage {
  const record = readRecord(data, 'response')
  const messages = readArray(field(record, 'messages', 'response'), 'response.messages').map((m, i) => parseChatMessageView(m, `response.messages[${i}]`))
  for (let i = 1; i < messages.length; i += 1) {
    if (messages[i]!.seq <= messages[i - 1]!.seq) throw new Error('response.messages must be in ascending seq order')
  }
  return { messages, hasMore: readBoolean(field(record, 'hasMore', 'response'), 'response.hasMore') }
}

const chatPath = (matchId: string) => `/api/matches/${encodeURIComponent(matchId)}/chat`

/** `GET /api/matches/:id/chat` (public): the latest page, `before` (older) or `after` (newer). */
export function getChatPage(matchId: string, request: ChatPageRequest = {}, options: { signal?: AbortSignal } = {}, client: HttpClient = httpClient): Promise<ChatPage> {
  const query = new URLSearchParams()
  if (request.before !== undefined) query.set('before', String(request.before))
  if (request.after !== undefined) query.set('after', String(request.after))
  if (request.limit !== undefined) query.set('limit', String(request.limit))
  const suffix = query.size > 0 ? `?${query}` : ''
  return client.get(`${chatPath(matchId)}${suffix}`, parseChatPage, options)
}

/** `POST /api/matches/:id/chat` (authenticated; the sender is the token's user). */
export function sendChatMessage(matchId: string, text: string, client: HttpClient = httpClient): Promise<ChatMessageView> {
  return client.request(chatPath(matchId), (data) => parseChatMessageView(readRecord(data, 'response').message, 'response.message'), {
    method: 'POST',
    body: { text },
  })
}

export interface ChatApi {
  page(matchId: string, request: ChatPageRequest, options: { signal: AbortSignal }): Promise<ChatPage>
  send(matchId: string, text: string): Promise<ChatMessageView>
}

export const defaultChatApi: ChatApi = {
  page: (matchId, request, options) => getChatPage(matchId, request, options),
  send: (matchId, text) => sendChatMessage(matchId, text),
}
