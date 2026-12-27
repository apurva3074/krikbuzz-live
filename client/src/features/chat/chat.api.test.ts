import { describe, expect, it, vi } from 'vitest'
import { createHttpClient } from '../../api/http'
import { chatMessage } from '../../test/fixtures/chat'
import { getChatPage, parseChatPage, sendChatMessage } from './chat.api'

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })

describe('chat API', () => {
  it('parses a page of messages', () => {
    const page = { messages: [chatMessage(1), chatMessage(2)], hasMore: true }
    expect(parseChatPage(page)).toEqual(page)
  })

  it.each([
    ['descending order', { messages: [chatMessage(2), chatMessage(1)], hasMore: false }],
    ['a missing sender name', { messages: [{ ...chatMessage(1), user: { id: 'u1' } }], hasMore: false }],
    ['an invalid date', { messages: [{ ...chatMessage(1), createdAt: 'yesterday' }], hasMore: false }],
    ['seq 0', { messages: [{ ...chatMessage(1), seq: 0 }], hasMore: false }],
    ['no hasMore', { messages: [] }],
  ])('rejects %s', (_label, body) => {
    expect(() => parseChatPage(body)).toThrow()
  })

  it('builds the history query and validates the response', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => json({ messages: [chatMessage(4)], hasMore: false }))
    const client = createHttpClient({ baseUrl: '', fetch })
    await getChatPage('demo', { after: 3, limit: 100 }, {}, client)
    await getChatPage('demo', { before: 10 }, {}, client)
    await getChatPage('demo', {}, {}, client)
    expect(fetch.mock.calls.map((c) => c[0])).toEqual(['/api/matches/demo/chat?after=3&limit=100', '/api/matches/demo/chat?before=10', '/api/matches/demo/chat'])
    const bad = createHttpClient({ baseUrl: '', fetch: async () => json({ messages: 'nope', hasMore: false }) })
    await expect(getChatPage('demo', {}, {}, bad)).rejects.toMatchObject({ kind: 'invalid-response' })
  })

  it('sends only the text', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => json({ message: chatMessage(1) }, 201))
    await expect(sendChatMessage('demo', 'Hello', createHttpClient({ baseUrl: '', fetch }))).resolves.toEqual(chatMessage(1))
    expect(fetch.mock.calls[0]![1]).toMatchObject({ method: 'POST', body: '{"text":"Hello"}' })
  })
})
