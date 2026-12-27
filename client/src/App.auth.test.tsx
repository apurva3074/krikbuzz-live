import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import type { Match } from './api/types/match'
import { LiveMatchSession } from './features/live-match/live/session'
import { ASHA, authSetup, TOKEN } from './test/fixtures/auth'
import { FakeNetwork, READY_AFTER_OPENING_OVER, socketRecorder } from './test/fixtures/live'
import { matchPayload } from './test/fixtures/matches'
import { fakePredictionsApi } from './test/fixtures/predictions'

function stubServer() {
  const fetchMock = vi.fn<typeof fetch>((input) => {
    const url = String(input)
    if (url === '/api/health') return Promise.resolve(new Response('{"status":"ok"}', { status: 200 }))
    if (url === '/api/matches') return Promise.resolve(new Response(JSON.stringify({ matches: [matchPayload()] }), { status: 200 }))
    return Promise.resolve(new Response('{"error":{"code":"NOT_FOUND","message":"not stubbed"}}', { status: 404 }))
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

beforeEach(() => {
  window.location.hash = '#/matches'
})
afterEach(() => {
  window.location.hash = ''
})

async function renderApp(token: string | null = null) {
  stubServer()
  const auth = authSetup({ token })
  const recorder = socketRecorder()
  const sessions: LiveMatchSession[] = []
  const createSession = (match: Match) => {
    const session = new LiveMatchSession({
      match,
      wsBaseUrl: 'ws://localhost:5173',
      // The session then hydrates from the ready snapshot alone (its documented fallback).
      fetchHistory: () => Promise.reject(new Error('history unavailable in this test')),
      createSocket: recorder.createSocket,
      network: new FakeNetwork(),
      random: () => 1,
    })
    sessions.push(session)
    return session
  }
  const api = fakePredictionsApi()
  render(<App authStore={auth.store} createSession={createSession} predictionsApi={api} />)
  // The live socket opens and goes live.
  await screen.findByRole('heading', { name: 'Predict the over' })
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
  const socket = recorder.latest()
  act(() => {
    socket.open()
    socket.send(READY_AFTER_OPENING_OVER)
  })
  return { auth, recorder, sessions, api, socket }
}

/** The live session is the original one, its socket is still open and no other socket was opened. */
function expectSameLiveSession(t: Awaited<ReturnType<typeof renderApp>>) {
  expect(t.sessions).toHaveLength(1)
  expect(t.recorder.sockets).toHaveLength(1)
  expect(t.socket.closeCalls).toEqual([])
  expect(t.socket.detached).toBe(false)
  expect(t.sessions[0]!.getState().connection.kind).toBe('live')
}

describe('App: authentication and the public live match', () => {
  it('anonymous visitors see Login and Sign Up, and the live match without logging in', async () => {
    const t = await renderApp()
    const account = screen.getByRole('navigation', { name: 'Account' })
    expect(account).toHaveTextContent('Login')
    expect(account).toHaveTextContent('Sign Up')
    expect(screen.getByRole('region', { name: 'Live match' })).toBeInTheDocument()
    expectSameLiveSession(t)
  })

  it('restores a stored session at startup: the header shows the name and Logout', async () => {
    await renderApp(TOKEN)
    expect(await screen.findByText('Signed in as', { exact: false })).toHaveTextContent('Signed in as Asha')
    expect(screen.getByRole('button', { name: 'Logout' })).toBeInTheDocument()
    expect(screen.queryByRole('navigation', { name: 'Account' })).not.toBeInTheDocument()
  })

  it('logging in and out changes the header but never interrupts the live WebSocket session', async () => {
    const t = await renderApp()
    await userEvent.click(screen.getByRole('link', { name: 'Login' }))
    expect(await screen.findByRole('heading', { name: 'Log in' })).toBeInTheDocument()
    expect(window.location.hash).toBe('#/login?next=%2Fmatches')
    expectSameLiveSession(t) // the match page stays mounted under the login page

    await userEvent.type(screen.getByLabelText('Email', { selector: 'input' }), 'asha@example.com')
    await userEvent.type(screen.getByLabelText('Password', { selector: 'input' }), 'secret-password')
    await userEvent.click(screen.getByRole('button', { name: 'Log in' }))
    expect(await screen.findByRole('button', { name: 'Logout' })).toBeInTheDocument()
    expect(screen.getByText('Signed in as', { exact: false })).toHaveTextContent(ASHA.name)
    expect(screen.queryByRole('heading', { name: 'Log in' })).not.toBeInTheDocument()
    expect(t.auth.storage.data.get('krickbuzz.accessToken')).toBe(TOKEN)
    expect(window.location.hash).toBe('#/matches')
    expectSameLiveSession(t)

    await userEvent.click(screen.getByRole('button', { name: 'Logout' }))
    expect(await screen.findByRole('navigation', { name: 'Account' })).toBeInTheDocument()
    expect(t.auth.storage.data.has('krickbuzz.accessToken')).toBe(false)
    expectSameLiveSession(t)
  })

  it('"Log in to predict" returns to the predictions after login', async () => {
    await renderApp()
    await userEvent.click(screen.getByRole('link', { name: 'Log in to predict' }))
    await screen.findByRole('heading', { name: 'Log in' })
    expect(window.location.hash).toBe('#/login?next=%2Fpredictions')
    await userEvent.type(screen.getByLabelText('Email', { selector: 'input' }), 'asha@example.com')
    await userEvent.type(screen.getByLabelText('Password', { selector: 'input' }), 'secret-password')
    await userEvent.click(screen.getByRole('button', { name: 'Log in' }))
    await screen.findByRole('button', { name: 'Logout' })
    expect(window.location.hash).toBe('#/predictions')
  })

  it('signup from the header logs the new user in on the public match page', async () => {
    const t = await renderApp()
    await userEvent.click(screen.getByRole('link', { name: 'Sign Up' }))
    await screen.findByRole('heading', { name: 'Create your account' })
    await userEvent.type(screen.getByLabelText('Name', { selector: 'input' }), 'Asha')
    await userEvent.type(screen.getByLabelText('Email', { selector: 'input' }), 'asha@example.com')
    await userEvent.type(screen.getByLabelText('Password', { selector: 'input' }), 'secret-password')
    await userEvent.type(screen.getByLabelText('Confirm password', { selector: 'input' }), 'secret-password')
    await userEvent.click(screen.getByRole('button', { name: 'Sign up' }))
    expect(await screen.findByRole('button', { name: 'Logout' })).toBeInTheDocument()
    expect(window.location.hash).toBe('#/matches')
    expectSameLiveSession(t)
  })
})
