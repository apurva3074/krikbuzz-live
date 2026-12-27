import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { Match } from '../../../api/types/match'
import { COMPLETED_MATCH, DEMO_MATCH, demoLiveState, sessionState, UPCOMING_MATCH } from '../../../test/fixtures/session'
import type { LiveMatchSessionState } from '../live/session'
import type { LiveMatch, LiveMatchState } from '../state/liveMatch.types'
import { LiveSessionPanel } from './LiveSessionPanel'

function live(patch: Partial<LiveMatch> = {}): LiveMatchState {
  const state = demoLiveState()
  if (state.phase !== 'live') throw new Error('expected live')
  return { ...state, live: { ...state.live, ...patch } }
}

function renderPanel(state: LiveMatchSessionState | null, match: Match = DEMO_MATCH, onRetry = vi.fn()) {
  render(<LiveSessionPanel match={match} snapshot={state === null ? null : { matchId: match.id, state }} onRetry={onRetry} />)
  return { onRetry }
}

const close = { code: 1006, reason: '', wasClean: false }

describe('LiveSessionPanel', () => {
  it('renders the full scoreboard for a live, synchronised match', () => {
    renderPanel(sessionState({ live: demoLiveState(), connection: { kind: 'live' }, history: { kind: 'loaded' } }))
    expect(screen.getByRole('status')).toHaveTextContent('Live updates connected')
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('Coastal Comets v Highland Hawks')
    expect(screen.getByRole('region', { name: 'Live match' })).toHaveTextContent('Krikbuzz Live Demo Match')
    expect(within(screen.getByRole('region', { name: 'Score' })).getByText('12/0')).toBeInTheDocument()
    expect(screen.getByRole('listitem', { name: 'Striker' })).toHaveTextContent('Comets Player 2')
    expect(screen.getByRole('listitem', { name: 'Non-striker' })).toHaveTextContent('Comets Player 1')
    expect(screen.getByText('Between overs: the next bowler is not known yet.')).toBeInTheDocument()
    expect(within(screen.getByRole('list', { name: 'Over 1' })).getAllByRole('listitem')).toHaveLength(8)
  })

  it('identifies the match from the summary before the first snapshot, without a score', () => {
    renderPanel(null)
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('Coastal Comets v Highland Hawks')
    expect(screen.getByRole('status')).toHaveTextContent('Connecting…')
    expect(screen.getByText('Waiting for the live snapshot…')).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Score' })).not.toBeInTheDocument()
  })

  it('shows "No score yet" for a live state without a score', () => {
    renderPanel(sessionState({ live: live({ score: null, crease: null, recentBalls: [], battingTeamId: null }), connection: { kind: 'live' } }), UPCOMING_MATCH)
    expect(screen.getByText('No score yet')).toBeInTheDocument()
    expect(screen.getByText('No deliveries yet.')).toBeInTheDocument()
    expect(screen.getByText('The batters are shown with the next delivery.')).toBeInTheDocument()
  })

  it('takes the match status from the live state', () => {
    renderPanel(sessionState({ live: live({ match: { ...demoMatchInfo(), status: 'COMPLETED' } }), connection: { kind: 'live' } }), COMPLETED_MATCH)
    expect(screen.getByText('Completed')).toBeInTheDocument()
  })

  it('shows a target only when the live state knows it', () => {
    renderPanel(sessionState({ live: live({ score: { innings: 2, runs: 20, wickets: 1, legalBalls: 30, runRate: 4 }, target: 58, battingTeamId: 'team2' }), connection: { kind: 'live' } }))
    expect(within(screen.getByRole('region', { name: 'Score' })).getByText('Target')).toBeInTheDocument()
    expect(screen.getByText('Need 38 runs from 90 balls')).toBeInTheDocument()
  })

  it('never shows green Live with an unresolved gap', () => {
    renderPanel(sessionState({ live: live({ sync: { kind: 'gap', missingFromSeq: 9, latestSeenSeq: 11 } }), connection: { kind: 'live' }, recovery: { kind: 'fetching', since: 8 } }))
    expect(screen.getByRole('status')).toHaveTextContent('Catching up')
    expect(screen.getByRole('status')).not.toHaveTextContent('Live')
    expect(screen.getByText('Catching up on missed deliveries…')).toBeInTheDocument()
  })

  it('shows reconnecting and offline states while keeping the last known score', () => {
    renderPanel(sessionState({ live: demoLiveState(), connection: { kind: 'reconnecting', attempt: 2, delayMs: 2_000, waitingForNetwork: false, lastClose: close } }))
    expect(screen.getByRole('status')).toHaveTextContent('Reconnecting (attempt 2)')
    expect(screen.getByText('12/0')).toBeInTheDocument()
  })

  it('shows a stopped session with a working Retry', async () => {
    const { onRetry } = renderPanel(sessionState({ live: demoLiveState(), connection: { kind: 'stopped', reason: 'protocol-error', lastClose: null } }))
    expect(screen.getByRole('status')).toHaveTextContent('Stopped')
    expect(screen.getByRole('alert')).toHaveTextContent('Live data from the server could not be read.')
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it('offers no Retry after an intentional disconnect', () => {
    renderPanel(sessionState({ connection: { kind: 'stopped', reason: 'disconnected', lastClose: null } }))
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument()
  })

  it('says when the recent deliveries could not be loaded', () => {
    renderPanel(sessionState({ live: live({ recentBalls: [] }), connection: { kind: 'live' }, history: { kind: 'failed', error: new Error('timeout') } }))
    expect(screen.getByText('Recent deliveries could not be loaded.')).toBeInTheDocument()
    expect(screen.getByText('No deliveries yet.')).toBeInTheDocument()
  })

  it('stacks the batting and bowling cards beside the score, wrapping below it on small screens', () => {
    renderPanel(sessionState({ live: demoLiveState(), connection: { kind: 'live' } }))
    const crease = screen.getByRole('region', { name: 'Batting' }).parentElement!
    expect(within(crease).getByRole('region', { name: 'Bowling' })).toBeInTheDocument()
    const body = crease.parentElement!
    expect(body).toHaveClass('flex', 'flex-wrap')
    expect(within(body).getByRole('region', { name: 'Score' })).toBeInTheDocument()
  })
})

function demoMatchInfo() {
  const state = demoLiveState()
  if (state.phase !== 'live') throw new Error('expected live')
  return state.live.match
}
