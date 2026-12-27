import { StrictMode } from 'react'
import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../../api/http'
import type { BallEvent } from '../../../api/types/ball'
import type { Match } from '../../../api/types/match'
import { openingBalls } from '../../../test/fixtures/innings'
import { READY_AFTER_OPENING_OVER, readyMessage, socketRecorder } from '../../../test/fixtures/live'
import { COMPLETED_MATCH, DEMO_MATCH, demoLiveState, fakeSessionFactory, SECOND_LIVE_MATCH, UPCOMING_MATCH } from '../../../test/fixtures/session'
import type { LoadMatches } from '../hooks/useMatches'
import { LiveMatchSession } from '../live/session'
import { LiveMatchPage } from './LiveMatchPage'

function loader() {
  const calls: { signal: AbortSignal; resolve: (matches: Match[]) => void; reject: (error: unknown) => void }[] = []
  const load = vi.fn<LoadMatches>(({ signal }) => new Promise((resolve, reject) => calls.push({ signal, resolve, reject })))
  return { load, calls, resolve: (matches: Match[]) => act(async () => calls.at(-1)!.resolve(matches)) }
}

async function renderPage(matches: Match[]) {
  const fake = fakeSessionFactory()
  const matchesLoader = loader()
  render(<LiveMatchPage loadMatches={matchesLoader.load} createSession={fake.factory} />)
  await matchesLoader.resolve(matches)
  return { fake, matchesLoader }
}

describe('LiveMatchPage: loading matches', () => {
  it('shows loading while the matches load', () => {
    render(<LiveMatchPage loadMatches={loader().load} createSession={fakeSessionFactory().factory} />)
    expect(screen.getByText('Loading matches…')).toBeInTheDocument()
  })

  it('shows an API error with a way to try again', async () => {
    const matchesLoader = loader()
    render(<LiveMatchPage loadMatches={matchesLoader.load} createSession={fakeSessionFactory().factory} />)
    await act(async () => matchesLoader.calls[0]!.reject(new ApiError({ kind: 'http', status: 503, message: 'The server is busy; retry later', retryable: true })))
    expect(screen.getByRole('alert')).toHaveTextContent('The matches could not be loaded: The server is busy; retry later')
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(screen.getByText('Loading matches…')).toBeInTheDocument()
    await matchesLoader.resolve([DEMO_MATCH])
    expect(screen.getByRole('button', { name: /Krikbuzz Live Demo Match/ })).toBeInTheDocument()
  })

  it('shows an empty match list without starting a session', async () => {
    const { fake } = await renderPage([])
    expect(screen.getByText('No matches are available.')).toBeInTheDocument()
    expect(fake.sessions).toHaveLength(0)
  })

  it('lists the matches without selecting one when none is live', async () => {
    const { fake } = await renderPage([UPCOMING_MATCH, COMPLETED_MATCH])
    const list = screen.getByRole('list', { name: 'Matches' })
    expect(within(list).getAllByRole('button')).toHaveLength(2)
    expect(screen.getByText('Select a match to follow it live.')).toBeInTheDocument()
    expect(fake.sessions).toHaveLength(0)
  })
})

describe('LiveMatchPage: following a match', () => {
  it('selects the first live match and starts its session', async () => {
    const { fake } = await renderPage([COMPLETED_MATCH, DEMO_MATCH])
    expect(screen.getByRole('button', { name: /Krikbuzz Live Demo Match/ })).toHaveAttribute('aria-pressed', 'true')
    expect(fake.active().map((session) => session.matchId)).toEqual(['demo'])
    expect(screen.getByRole('status')).toHaveTextContent('Connecting…')
    expect(screen.getByText('Waiting for the live snapshot…')).toBeInTheDocument()
  })

  it('shows the connection status and the score from the session state', async () => {
    const { fake } = await renderPage([DEMO_MATCH])
    act(() => fake.latest().emit({ live: demoLiveState(), connection: { kind: 'live' }, history: { kind: 'loaded' } }))
    const panel = screen.getByRole('region', { name: 'Live match' })
    expect(within(panel).getByRole('status')).toHaveTextContent('Live')
    expect(panel).toHaveTextContent('12/0')
    const score = within(panel).getByRole('region', { name: 'Score' })
    expect(within(score).getByText('Overs').nextElementSibling).toHaveTextContent('1.0')
    expect(within(score).getByText('Run rate').nextElementSibling).toHaveTextContent('12.00')
    expect(panel).toHaveTextContent('Coastal Comets')
    expect(panel).toHaveTextContent('Coastal Comets batting, 1st innings')
  })

  it('shows reconnecting, gap and history-failed states', async () => {
    const { fake } = await renderPage([DEMO_MATCH])
    const live = demoLiveState()
    if (live.phase !== 'live') throw new Error('expected live')
    act(() =>
      fake.latest().emit({
        live: { ...live, live: { ...live.live, sync: { kind: 'gap', missingFromSeq: 9, latestSeenSeq: 11 } } },
        connection: { kind: 'reconnecting', attempt: 3, delayMs: 4_000, waitingForNetwork: false, lastClose: { code: 1006, reason: '', wasClean: false } },
        history: { kind: 'failed', error: new Error('timeout') },
      }),
    )
    expect(screen.getByRole('status')).toHaveTextContent('Reconnecting (attempt 3)')
    expect(screen.getByText('Catching up on missed deliveries…')).toBeInTheDocument()
    expect(screen.getByText('Recent deliveries could not be loaded.')).toBeInTheDocument()
  })

  it('shows a stopped session with a retry that reaches the session', async () => {
    const { fake } = await renderPage([DEMO_MATCH])
    act(() => fake.latest().emit({ connection: { kind: 'stopped', reason: 'match-not-found', lastClose: { code: 4404, reason: 'match not found', wasClean: true } } }))
    expect(screen.getByRole('status')).toHaveTextContent('Stopped')
    expect(screen.getByRole('alert')).toHaveTextContent('This match has no live data yet')
    expect(screen.queryByText('Waiting for the live snapshot…')).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(fake.latest().retries).toBe(1)
  })

  it('switching matches disposes the old session; the old one can no longer change the page', async () => {
    const { fake } = await renderPage([DEMO_MATCH, SECOND_LIVE_MATCH])
    const demo = fake.latest()
    await userEvent.click(screen.getByRole('button', { name: /Cup Final/ }))
    expect(demo).toMatchObject({ disposed: true, listenerCount: 0 })
    expect(fake.active().map((session) => session.matchId)).toEqual(['final'])
    expect(screen.getByRole('region', { name: 'Live match' })).toHaveTextContent('Cup Final')

    act(() => demo.emit({ live: demoLiveState(), connection: { kind: 'live' } }))
    expect(screen.getByRole('status')).toHaveTextContent('Connecting…')
    expect(screen.queryByText('12/0')).not.toBeInTheDocument()
  })

  it('selecting the same match again does not create another session', async () => {
    const { fake } = await renderPage([DEMO_MATCH, SECOND_LIVE_MATCH])
    await userEvent.click(screen.getByRole('button', { name: /Krikbuzz Live Demo Match/ }))
    await userEvent.click(screen.getByRole('button', { name: /Krikbuzz Live Demo Match/ }))
    expect(fake.sessions).toHaveLength(1)
  })

  it('unmounting disposes the session', async () => {
    const fake = fakeSessionFactory()
    const matchesLoader = loader()
    const { unmount } = render(<LiveMatchPage loadMatches={matchesLoader.load} createSession={fake.factory} />)
    await matchesLoader.resolve([DEMO_MATCH])
    unmount()
    expect(fake.active()).toEqual([])
  })
})

describe('LiveMatchPage with the real LiveMatchSession (fake sockets)', () => {
  it('StrictMode: one socket, live score, a clean switch and a clean unmount', async () => {
    const recorder = socketRecorder()
    const histories: { matchId: string; resolve: (balls: BallEvent[]) => void }[] = []
    const createSession = (match: Match) =>
      new LiveMatchSession({
        match,
        wsBaseUrl: 'ws://localhost:5173',
        createSocket: recorder.createSocket,
        network: null,
        fetchHistory: (matchId) => new Promise((resolve) => histories.push({ matchId, resolve })),
      })
    const matchesLoader = loader()
    const { unmount } = render(
      <StrictMode>
        <LiveMatchPage loadMatches={matchesLoader.load} createSession={createSession} />
      </StrictMode>,
    )
    await matchesLoader.resolve([DEMO_MATCH, SECOND_LIVE_MATCH])
    await act(async () => {}) // the session connects on a microtask

    // The StrictMode effect re-run disposed the first session before it opened a socket.
    expect(recorder.sockets).toHaveLength(1)
    expect(recorder.latest().url).toBe('ws://localhost:5173/ws?matchId=demo')

    await act(async () => {
      recorder.latest().open()
      recorder.latest().send(READY_AFTER_OPENING_OVER)
      histories.at(-1)!.resolve(openingBalls().slice(0, 8))
    })
    expect(screen.getByRole('status')).toHaveTextContent('Live')
    expect(screen.getByRole('region', { name: 'Live match' })).toHaveTextContent('12/0')

    await userEvent.click(screen.getByRole('button', { name: /Cup Final/ }))
    await act(async () => {})
    const [demoSocket, finalSocket] = recorder.sockets
    expect(demoSocket!.detached).toBe(true)
    expect(demoSocket!.closeCalls).toEqual([{ code: 1000, reason: 'client disconnect' }])
    expect(recorder.sockets).toHaveLength(2)
    expect(finalSocket!.url).toBe('ws://localhost:5173/ws?matchId=final')

    // A message on the old socket (already detached) cannot reach the page.
    demoSocket!.send(openingBalls()[8])
    expect(screen.queryByText('12/0')).not.toBeInTheDocument()

    await act(async () => {
      finalSocket!.send(readyMessage({ matchId: 'final', lastSeq: 0 }))
      histories.at(-1)!.resolve([])
    })
    expect(screen.getByRole('region', { name: 'Live match' })).toHaveTextContent('0/0')

    unmount()
    expect(recorder.sockets.every((socket) => socket.detached)).toBe(true)
  })
})

describe('LiveMatchPage: the match in the route', () => {
  async function renderRouted(matchId: string | null, onSelectMatch = vi.fn()) {
    const fake = fakeSessionFactory()
    const matchesLoader = loader()
    const page = (id: string | null) => <LiveMatchPage loadMatches={matchesLoader.load} createSession={fake.factory} matchId={id} onSelectMatch={onSelectMatch} />
    const { rerender } = render(page(matchId))
    await matchesLoader.resolve([DEMO_MATCH, SECOND_LIVE_MATCH])
    return { fake, rerender: (id: string | null) => rerender(page(id)), onSelectMatch }
  }

  it('follows the match the route names instead of the live one', async () => {
    const { fake } = await renderRouted('final')
    expect(fake.active().map((session) => session.matchId)).toEqual(['final'])
  })

  it('switches when the route names another match, and keeps the selection when the route drops the id', async () => {
    const { fake, rerender } = await renderRouted(null)
    expect(fake.active().map((session) => session.matchId)).toEqual(['demo'])
    rerender('final')
    expect(fake.active().map((session) => session.matchId)).toEqual(['final'])
    const final = fake.latest()
    rerender(null)
    expect(fake.latest()).toBe(final)
    expect(final.disposed).toBe(false)
  })

  it('reports a picked match so the route can follow it', async () => {
    const { onSelectMatch } = await renderRouted(null)
    await userEvent.click(screen.getByRole('button', { name: /Cup Final/ }))
    expect(onSelectMatch).toHaveBeenCalledWith('final')
  })

  it('says when the routed match does not exist, and offers the live one', async () => {
    const { fake } = await renderRouted('gone')
    expect(screen.getByRole('alert')).toHaveTextContent('That match could not be found.')
    expect(fake.sessions).toHaveLength(0)
    await userEvent.click(screen.getByRole('button', { name: 'Show the live match' }))
    expect(fake.active().map((session) => session.matchId)).toEqual(['demo'])
  })
})

describe('LiveMatchPage: a completed match', () => {
  it('shows the scorecard instead of following it live', async () => {
    const fake = fakeSessionFactory()
    const matchesLoader = loader()
    const loadBalls = vi.fn(async () => [])
    render(<LiveMatchPage loadMatches={matchesLoader.load} createSession={fake.factory} matchId="final" loadBalls={loadBalls} />)
    await matchesLoader.resolve([DEMO_MATCH, COMPLETED_MATCH])
    expect(screen.getByRole('heading', { name: 'Scorecard' })).toBeInTheDocument()
    expect(await screen.findByText('No ball-by-ball data')).toBeInTheDocument()
    expect(loadBalls).toHaveBeenCalledWith('final', expect.any(AbortSignal))
    expect(fake.sessions).toHaveLength(0)
  })
})
