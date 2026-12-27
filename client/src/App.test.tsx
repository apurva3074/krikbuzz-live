import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'

function stubServer() {
  const fetchMock = vi.fn<typeof fetch>((input) =>
    Promise.resolve(new Response(String(input) === '/api/health' ? '{"status":"ok"}' : '{"matches":[]}', { status: 200 })),
  )
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

beforeEach(() => {
  window.location.hash = ''
})
afterEach(() => {
  window.location.hash = ''
})

describe('App', () => {
  it('lands on the home page, which lists the matches without opening a live connection', async () => {
    stubServer()
    const sockets = vi.fn()
    vi.stubGlobal('WebSocket', sockets)

    render(<App />)

    expect(screen.getByRole('heading', { level: 1, name: 'Krickbuzz' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 2, name: /Live cricket, ball by ball/ })).toBeInTheDocument()
    expect(await screen.findByText('Server online')).toBeInTheDocument()
    expect(await screen.findByText('No matches are live right now.')).toBeInTheDocument()
    expect(sockets).not.toHaveBeenCalled()

    await userEvent.click(screen.getByRole('link', { name: 'Browse matches' }))

    expect(window.location.hash).toBe('#/matches')
    expect(await screen.findByText('No matches are available.')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { level: 2, name: /Live cricket, ball by ball/ })).not.toBeInTheDocument()
  })

  it('renders the match page at #/matches and checks the server through /api/health', async () => {
    window.location.hash = '#/matches'
    const fetchMock = stubServer()

    render(<App />)

    expect(screen.getByRole('main')).toBeInTheDocument()
    expect(await screen.findByText('Server online')).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledWith('/api/health', expect.objectContaining({ method: 'GET' }))
    expect(await screen.findByText('No matches are available.')).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledWith('/api/matches', expect.objectContaining({ method: 'GET' }))
  })

  it('routes to the Leaderboard, Profile and Admin pages, keeping the header', async () => {
    stubServer()
    render(<App />)

    for (const [hash, heading] of [
      ['#/leaderboard', 'Leaderboard'],
      ['#/profile', 'Profile'],
      ['#/admin', 'Admin'],
    ] as const) {
      act(() => {
        window.location.hash = hash
        window.dispatchEvent(new HashChangeEvent('hashchange'))
      })
      expect(await screen.findByRole('heading', { level: 2, name: heading })).toBeInTheDocument()
      expect(screen.getByRole('heading', { level: 1, name: 'Krickbuzz' })).toBeInTheDocument()
    }
    expect(await screen.findByRole('link', { name: 'Log in' })).toHaveAttribute('href', '#/login?next=%2Fadmin')
  })
})
