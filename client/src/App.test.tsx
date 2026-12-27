import { act, render, screen, within } from '@testing-library/react'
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
    expect(screen.getByRole('heading', { level: 2, name: 'Call the next over before it’s bowled.' })).toBeInTheDocument()
    expect(await screen.findByText('No matches are live right now.')).toBeInTheDocument()
    expect(screen.getByRole('contentinfo')).toHaveTextContent('© 2026 Krickbuzz')
    expect(sockets).not.toHaveBeenCalled()

    await userEvent.click(screen.getByRole('link', { name: 'Watch live' }))

    expect(window.location.hash).toBe('#/matches')
    expect(await screen.findByText('No matches are available.')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { level: 2, name: 'Call the next over before it’s bowled.' })).not.toBeInTheDocument()
  })

  it('renders the match page at #/matches', async () => {
    window.location.hash = '#/matches'
    const fetchMock = stubServer()

    render(<App />)

    expect(screen.getByRole('main')).toBeInTheDocument()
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
    expect(await within(screen.getByRole('main')).findByRole('link', { name: 'Log in' })).toHaveAttribute('href', '#/login?next=%2Fadmin')
  })
})
