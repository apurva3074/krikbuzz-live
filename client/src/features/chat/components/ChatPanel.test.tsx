import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { ApiError } from '../../../api/http'
import { authSetup, TOKEN } from '../../../test/fixtures/auth'
import { chatChannel, chatMessage, fakeChatApi, range } from '../../../test/fixtures/chat'
import { COMPLETED_MATCH, DEMO_MATCH, demoLiveState, sessionState } from '../../../test/fixtures/session'
import { AuthProvider } from '../../auth/AuthProvider'
import type { ConnectionStatus } from '../../live-match/live/connection'
import { ChatPanel } from './ChatPanel'

const flush = () => act(async () => {})
const snapshot = (connection: ConnectionStatus = { kind: 'live' }) => ({ matchId: 'demo', state: sessionState({ live: demoLiveState(), connection }) })

async function renderChat(options: { signedIn?: boolean; api?: ReturnType<typeof fakeChatApi>; match?: typeof DEMO_MATCH; connection?: ConnectionStatus } = {}) {
  const auth = authSetup({ token: options.signedIn ? TOKEN : null })
  const fake = options.api ?? fakeChatApi(range(1, 3))
  const channel = chatChannel()
  const match = options.match ?? DEMO_MATCH
  const view = render(
    <AuthProvider store={auth.store}>
      <ChatPanel match={match} snapshot={match === DEMO_MATCH ? snapshot(options.connection) : null} subscribeChat={channel.subscribe} api={fake.api} />
    </AuthProvider>,
  )
  await flush()
  await flush()
  const rerender = async (connection: ConnectionStatus) => {
    view.rerender(
      <AuthProvider store={auth.store}>
        <ChatPanel match={match} snapshot={snapshot(connection)} subscribeChat={channel.subscribe} api={fake.api} />
      </AuthProvider>,
    )
    await flush()
    await flush()
  }
  return { fake, channel, rerender }
}

const items = () => within(screen.getByRole('log', { name: 'Chat messages' })).getAllByRole('listitem')
const shownSeqs = () => items().map((li) => Number(li.dataset.seq))

describe('ChatPanel: reading (public)', () => {
  it('shows the history oldest first, with sender names and timestamps', async () => {
    await renderChat()
    expect(shownSeqs()).toEqual([1, 2, 3])
    const first = items()[0]!
    expect(first).toHaveTextContent('Ben')
    expect(first).toHaveTextContent('Message 1')
    expect(within(first).getByText((_, el) => el?.tagName === 'TIME')).toHaveAttribute('dateTime', chatMessage(1).createdAt)
  })

  it('shows the empty state', async () => {
    await renderChat({ api: fakeChatApi([]) })
    expect(screen.getByText('No messages yet. Start the conversation!')).toBeInTheDocument()
  })

  it('shows a load error with a working retry', async () => {
    const fake = fakeChatApi(range(1, 2))
    fake.page.mockRejectedValueOnce(new ApiError({ kind: 'network', message: 'down', retryable: true }))
    await renderChat({ api: fake })
    expect(screen.getByRole('alert')).toHaveTextContent('The chat could not be loaded.')
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await flush()
    expect(shownSeqs()).toEqual([1, 2])
  })

  it('renders message text as plain text, never HTML', async () => {
    await renderChat({ api: fakeChatApi([chatMessage(1, { text: '<img src=x onerror=alert(1)><b>bold</b>' })]) })
    expect(items()[0]).toHaveTextContent('<img src=x onerror=alert(1)><b>bold</b>')
    expect(items()[0]!.querySelector('img, b')).toBeNull()
  })

  it('loads earlier messages', async () => {
    const fake = fakeChatApi(range(1, 60))
    await renderChat({ api: fake })
    expect(shownSeqs()[0]).toBe(11)
    await userEvent.click(screen.getByRole('button', { name: 'Load earlier messages' }))
    await flush()
    expect(fake.page).toHaveBeenCalledWith('demo', { before: 11 }, expect.anything())
    expect(shownSeqs()[0]).toBe(1)
    expect(screen.queryByRole('button', { name: 'Load earlier messages' })).not.toBeInTheDocument()
  })

  it('visitors can read and get a login prompt instead of the composer', async () => {
    await renderChat()
    expect(screen.getByRole('link', { name: 'Log in to chat' })).toHaveAttribute('href', '#/login?next=%2Fchat')
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
  })

  it('uses a scrollable, height-limited log that fits small screens', async () => {
    await renderChat()
    const log = screen.getByRole('log', { name: 'Chat messages' })
    expect(log.className).toMatch(/overflow-y-auto/)
    expect(log.className).toMatch(/max-h-80/)
    expect(items()[0]!.className).toMatch(/max-w-\[85%\]/)
  })
})

describe('ChatPanel: live messages', () => {
  it('appends live messages and de-duplicates by seq', async () => {
    const { channel } = await renderChat()
    act(() => {
      channel.emit(chatMessage(4))
      channel.emit(chatMessage(4))
      channel.emit(chatMessage(2))
    })
    expect(shownSeqs()).toEqual([1, 2, 3, 4])
  })

  it('recovers missed messages when a gap appears', async () => {
    const fake = fakeChatApi(range(1, 3))
    const { channel } = await renderChat({ api: fake })
    fake.state.messages.push(...range(4, 6))
    fake.page.mockClear()
    await act(async () => channel.emit(chatMessage(6)))
    await flush()
    expect(fake.page).toHaveBeenCalledWith('demo', { after: 3, limit: 100 }, expect.anything())
    expect(shownSeqs()).toEqual([1, 2, 3, 4, 5, 6])
  })

  it('shows a reconnecting indicator and catches up after the socket is live again', async () => {
    const fake = fakeChatApi(range(1, 3))
    const { rerender } = await renderChat({ api: fake })
    await rerender({ kind: 'reconnecting', attempt: 1, delayMs: 1000, waitingForNetwork: false, lastClose: { code: 1006, reason: '', wasClean: false } })
    expect(screen.getByRole('status')).toHaveTextContent('Reconnecting…')
    fake.state.messages.push(...range(4, 5)) // sent while disconnected: never replayed by the socket
    fake.page.mockClear()
    await rerender({ kind: 'live' })
    expect(screen.queryByText(/Reconnecting/)).not.toBeInTheDocument()
    expect(fake.page).toHaveBeenCalledWith('demo', { after: 3, limit: 100 }, expect.anything())
    expect(shownSeqs()).toEqual([1, 2, 3, 4, 5])
  })
})

describe('ChatPanel: sending', () => {
  it('sends with a loading state, clears the input and shows the message once (socket echo ignored)', async () => {
    const fake = fakeChatApi(range(1, 3))
    let finish!: () => void
    const realSend = fake.send.getMockImplementation()!
    fake.send.mockImplementationOnce((matchId, text) => new Promise((resolve) => (finish = () => resolve(realSend(matchId, text)))))
    const { channel } = await renderChat({ signedIn: true, api: fake })
    const box = screen.getByRole('textbox', { name: 'Message' })
    await userEvent.type(box, '  What a catch!  ')
    expect(screen.getByText('13/500')).toBeInTheDocument() // trimmed: "What a catch!"
    await userEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(screen.getByRole('button', { name: 'Sending…' })).toBeDisabled()
    await act(async () => finish())
    await flush()
    expect(fake.send).toHaveBeenCalledWith('demo', 'What a catch!')
    expect(box).toHaveValue('')
    act(() => channel.emit(fake.state.messages.at(-1)!))
    expect(shownSeqs()).toEqual([1, 2, 3, 4])
    const own = items().at(-1)!
    expect(own).toHaveAttribute('aria-current', 'true')
    expect(own).toHaveTextContent('Asha(you)')
  })

  it('sends with Enter and keeps Shift+Enter for a new line', async () => {
    const fake = fakeChatApi([])
    await renderChat({ signedIn: true, api: fake })
    const box = screen.getByRole('textbox', { name: 'Message' })
    await userEvent.type(box, 'line one{Shift>}{Enter}{/Shift}line two')
    expect(fake.send).not.toHaveBeenCalled()
    await userEvent.type(box, '{Enter}')
    await flush()
    expect(fake.send).toHaveBeenCalledWith('demo', 'line one\nline two')
  })

  it('blocks empty and over-long messages before sending', async () => {
    const fake = fakeChatApi([])
    await renderChat({ signedIn: true, api: fake })
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()
    const box = screen.getByRole('textbox', { name: 'Message' })
    await userEvent.click(box)
    await userEvent.paste('x'.repeat(501))
    expect(screen.getByText('501/500')).toBeInTheDocument()
    expect(box).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()
  })

  it.each([
    [new ApiError({ kind: 'http', status: 429, code: 'TOO_MANY_REQUESTS', message: 'x', retryable: true, retryAfterMs: 4_000 }), "You're sending messages too quickly. Try again in 4 seconds."],
    [new ApiError({ kind: 'http', status: 409, code: 'DUPLICATE_MESSAGE', message: 'x', retryable: false }), 'You just sent that message.'],
    [
      new ApiError({ kind: 'http', status: 422, code: 'MESSAGE_REJECTED', message: "Please don't insult other fans.", retryable: false }),
      "Message not posted: Please don't insult other fans.",
    ],
    [new ApiError({ kind: 'http', status: 503, code: 'MODERATION_UNAVAILABLE', message: 'x', retryable: true }), 'Messages cannot be checked right now. Please try again shortly.'],
    [new ApiError({ kind: 'network', message: 'x', retryable: true }), 'Could not reach the server. Check your connection and try again.'],
  ])('keeps the text and explains a refusal: %s', async (error, message) => {
    const fake = fakeChatApi([])
    fake.send.mockRejectedValueOnce(error)
    await renderChat({ signedIn: true, api: fake })
    const box = screen.getByRole('textbox', { name: 'Message' })
    await userEvent.type(box, 'Hello{Enter}')
    await flush()
    expect(screen.getByRole('alert')).toHaveTextContent(message)
    expect(box).toHaveValue('Hello')
  })

  it('offers no composer while the match is not live', async () => {
    await renderChat({ signedIn: true, match: COMPLETED_MATCH })
    expect(screen.getByText('Chat opens while the match is live.')).toBeInTheDocument()
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
  })
})
