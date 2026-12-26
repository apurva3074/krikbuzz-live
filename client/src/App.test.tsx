import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import App from './App'

describe('App', () => {
  it('renders the Krickbuzz shell and checks the server through /api/health', async () => {
    const fetchMock = vi.fn<typeof fetch>((input) =>
      Promise.resolve(new Response(String(input) === '/api/health' ? '{"status":"ok"}' : '{"matches":[]}', { status: 200 })),
    )
    vi.stubGlobal('fetch', fetchMock)

    render(<App />)

    expect(screen.getByRole('heading', { level: 1, name: 'Krickbuzz' })).toBeInTheDocument()
    expect(screen.getByRole('main')).toBeInTheDocument()
    expect(await screen.findByText('Server online')).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledWith('/api/health', expect.objectContaining({ method: 'GET' }))
    expect(await screen.findByText('No matches are available.')).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledWith('/api/matches', expect.objectContaining({ method: 'GET' }))
  })
})
