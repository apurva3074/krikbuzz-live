import { act, render, screen, within } from '@testing-library/react'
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
  it('anonymous visitors see a log-in button, and the live match without logging in', async () => {
    const t = await renderApp()
    expect(screen.getByRole('link', { name: 'Log in or sign up' })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Live match' })).toBeInTheDocument()
    expectSameLiveSession(t)
  })

  it('restores a stored session at startup: the header shows a profile link', async () => {
    await renderApp(TOKEN)
    expect(await screen.findByRole('link', { name: 'Your profile' })).toHaveAttribute('href', '#/profile')
    expect(screen.getByRole('link', { name: 'Your profile' })).toHaveAttribute('title', 'Asha')
    expect(screen.queryByRole('link', { name: 'Log in or sign up' })).not.toBeInTheDocument()
  })

  it('logging in and out changes the header but never interrupts the live WebSocket session', async () => {
    const t = await renderApp()
    await userEvent.click(screen.getByRole('link', { name: 'Log in or sign up' }))
    expect(await screen.findByRole('heading', { name: 'Log in' })).toBeInTheDocument()
    expect(window.location.hash).toBe('#/login?next=%2Fmatches')
    expectSameLiveSession(t) // the match page stays mounted under the login page

    await userEvent.type(screen.getByLabelText('Email', { selector: 'input' }), 'asha@example.com')
    await userEvent.type(screen.getByLabelText('Password', { selector: 'input' }), 'secret-password')
    await userEvent.click(screen.getByRole('button', { name: 'Log in' }))
    expect(await screen.findByRole('link', { name: 'Your profile' })).toHaveAttribute('title', ASHA.name)
    expect(screen.queryByRole('heading', { name: 'Log in' })).not.toBeInTheDocument()
    expect(t.auth.storage.data.get('krickbuzz.accessToken')).toBe(TOKEN)
    expect(window.location.hash).toBe('#/matches')
    expectSameLiveSession(t)

    await userEvent.click(screen.getByRole('button', { name: 'Open menu' }))
    await userEvent.click(within(screen.getByRole('dialog', { name: 'Menu' })).getAllByRole('button', { name: 'Log out' })[0]!)
    expect(await screen.findByRole('link', { name: 'Log in or sign up' })).toBeInTheDocument()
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
    await screen.findByRole('link', { name: 'Your profile' })
    expect(window.location.hash).toBe('#/predictions')
  })

  it('signup from the menu logs the new user in on the public match page', async () => {
    const t = await renderApp()
    await userEvent.click(screen.getByRole('button', { name: 'Open menu' }))
    await userEvent.click(within(screen.getByRole('dialog', { name: 'Menu' })).getByRole('link', { name: 'Join free' }))
    await screen.findByRole('heading', { name: 'Create your account' })
    await userEvent.type(screen.getByLabelText('Name', { selector: 'input' }), 'Asha')
    await userEvent.type(screen.getByLabelText('Email', { selector: 'input' }), 'asha@example.com')
    await userEvent.type(screen.getByLabelText('Password', { selector: 'input' }), 'secret-password')
    await userEvent.type(screen.getByLabelText('Confirm password', { selector: 'input' }), 'secret-password')
    await userEvent.click(screen.getByRole('button', { name: 'Sign up' }))
    expect(await screen.findByRole('link', { name: 'Your profile' })).toBeInTheDocument()
    expect(window.location.hash).toBe('#/matches')
    expectSameLiveSession(t)
  })
})
