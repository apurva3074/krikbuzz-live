import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { authSetup, httpError, networkError, TOKEN } from '../../../test/fixtures/auth'
import { DEMO_MATCH } from '../../../test/fixtures/session'
import { AuthProvider } from '../../auth/AuthProvider'
import { type AskApi, type AskResult, parseAskResult } from '../ask.api'
import { AskMatchPanel } from './AskMatchPanel'

const flush = () => act(async () => {})

async function renderAsk(options: { signedIn?: boolean; ask?: AskApi['ask'] } = {}) {
  const auth = authSetup({ token: options.signedIn === false ? null : TOKEN })
  const api: AskApi = { ask: vi.fn(options.ask ?? (async () => ({ answered: false, reason: 'UNANSWERABLE', answer: 'No.', asOfSeq: 1 }) as AskResult)) }
  render(
    <AuthProvider store={auth.store}>
      <AskMatchPanel match={DEMO_MATCH} api={api} />
    </AuthProvider>,
  )
  await flush()
  await flush()
  return api
}

const box = () => screen.getByRole('textbox', { name: 'Question' })

describe('AskMatchPanel', () => {
  it('asks a logged-out visitor to log in', async () => {
    await renderAsk({ signedIn: false })
    expect(screen.getByRole('link', { name: 'Log in to ask' })).toBeInTheDocument()
    expect(screen.queryByRole('textbox')).toBeNull()
  })

  it('shows the answer and the facts it is based on', async () => {
    const api = await renderAsk({
      ask: async () => ({ answered: true, answer: 'They are 42/1 after 5.2 overs.', facts: [{ key: 'inn1.score', label: 'Score', value: '42/1' }], asOfSeq: 32 }),
    })
    await userEvent.type(box(), '  What is the score? ')
    await userEvent.click(screen.getByRole('button', { name: 'Ask' }))
    await flush()
    expect(api.ask).toHaveBeenCalledWith('demo', 'What is the score?')
    expect(screen.getByText('They are 42/1 after 5.2 overs.')).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 3, name: 'What is the score?' })).toBeInTheDocument()
    expect(screen.getByRole('list', { name: 'Facts used' })).toHaveTextContent('Score: 42/1')
  })

  it('shows only the latest question: a new question replaces the previous one', async () => {
    await renderAsk({ ask: async (_matchId, question) => ({ answered: true, answer: `Answer to ${question}`, facts: [], asOfSeq: 1 }) })
    await userEvent.type(box(), 'What is the score?{Enter}')
    await flush()
    await userEvent.type(box(), 'Who is bowling?{Enter}')
    await flush()
    expect(screen.getByRole('heading', { level: 3, name: 'Who is bowling?' })).toBeInTheDocument()
    expect(screen.getByText('Answer to Who is bowling?')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { level: 3, name: 'What is the score?' })).toBeNull()
    expect(screen.queryByText('Answer to What is the score?')).toBeNull()
    expect(screen.getAllByRole('listitem').filter((item) => item.closest('ol[aria-label="Questions and answers"]'))).toHaveLength(1)
  })

  it('shows a refusal for a question the data cannot answer', async () => {
    await renderAsk({ ask: async () => ({ answered: false, reason: 'UNANSWERABLE', answer: "The scorecard doesn't cover that.", asOfSeq: 3 }) })
    await userEvent.type(box(), 'Who wins the next World Cup?{Enter}')
    await flush()
    expect(screen.getByRole('status')).toHaveTextContent("No data yet")
    expect(screen.getByRole('status')).toHaveTextContent("The scorecard doesn't cover that.")
    expect(screen.queryByRole('list', { name: 'Facts used' })).toBeNull()
  })

  it.each([
    [httpError(503, 'AI_UNAVAILABLE'), 'The assistant is unavailable right now. Please try again shortly.'],
    [httpError(429, 'TOO_MANY_REQUESTS', 'x', { retryAfterMs: 2_000 }), "You're asking too quickly. Try again in 2 seconds."],
    [networkError(), 'Could not reach the server. Check your connection and try again.'],
  ])('explains a failure: %s', async (error, message) => {
    await renderAsk({ ask: async () => Promise.reject(error) })
    await userEvent.type(box(), 'Score?{Enter}')
    await flush()
    expect(screen.getByRole('alert')).toHaveTextContent(message)
  })

  it('needs at least 3 characters; example questions fill the box', async () => {
    await renderAsk()
    expect(screen.getByRole('button', { name: 'Ask' })).toBeDisabled()
    await userEvent.click(screen.getByRole('button', { name: 'Who is the top scorer?' }))
    expect(box()).toHaveValue('Who is the top scorer?')
    expect(screen.getByRole('button', { name: 'Ask' })).toBeEnabled()
  })
})

describe('parseAskResult', () => {
  it('reads answers and refusals strictly', () => {
    expect(parseAskResult({ answered: true, answer: 'A', facts: [{ key: 'k', label: 'L', value: 3 }], asOfSeq: 4 })).toEqual({
      answered: true,
      answer: 'A',
      facts: [{ key: 'k', label: 'L', value: 3 }],
      asOfSeq: 4,
    })
    expect(parseAskResult({ answered: false, reason: 'NO_DATA', answer: 'None yet', asOfSeq: null })).toMatchObject({ answered: false, reason: 'NO_DATA' })
    expect(() => parseAskResult({ answered: false, reason: 'MAYBE', answer: 'x', asOfSeq: null })).toThrow()
  })
})
