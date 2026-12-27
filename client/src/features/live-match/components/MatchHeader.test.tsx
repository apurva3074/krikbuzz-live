import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { DEMO_MATCH, demoLiveState, sessionState } from '../../../test/fixtures/session'
import { MatchHeader } from './MatchHeader'

describe('MatchHeader', () => {
  it('titles a live match by its teams, with the status, batting side, innings, name and connection', () => {
    render(<MatchHeader name="Krikbuzz Live Demo Match" status="LIVE" teams={DEMO_MATCH.teams} innings={1} battingTeamId="team1" sessionState={sessionState({ live: demoLiveState(), connection: { kind: 'live' } })} />)
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('Coastal Comets v Highland Hawks')
    expect(screen.getByText('Live')).toBeInTheDocument()
    expect(screen.getByText('Coastal Comets batting, 1st innings')).toBeInTheDocument()
    expect(screen.getByText('Krikbuzz Live Demo Match')).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('Live updates connected')
  })

  it('shows an upcoming match without an innings line', () => {
    render(<MatchHeader name="Opening game" status="UPCOMING" teams={DEMO_MATCH.teams} innings={null} battingTeamId={null} sessionState={null} />)
    expect(screen.getByText('Upcoming')).toBeInTheDocument()
    expect(screen.queryByText(/innings/)).not.toBeInTheDocument()
    expect(screen.queryByText(/batting/)).not.toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('Connecting…')
  })

  it('shows a completed match with the side that batted last', () => {
    render(<MatchHeader name="Cup Final" status="COMPLETED" teams={DEMO_MATCH.teams} innings={2} battingTeamId="team2" sessionState={null} />)
    expect(screen.getByText('Completed')).toBeInTheDocument()
    expect(screen.getByText('Highland Hawks batting, 2nd innings')).toBeInTheDocument()
  })

  it('falls back to the match name when it has no teams', () => {
    render(<MatchHeader name="No teams" status="LIVE" teams={[]} innings={1} battingTeamId={null} sessionState={null} />)
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('No teams')
    expect(screen.getByText('1st innings')).toBeInTheDocument()
  })

  it('puts the page’s action beside the title', () => {
    render(<MatchHeader name="x" status="LIVE" teams={DEMO_MATCH.teams} innings={null} battingTeamId={null} sessionState={null} aside={<button type="button">All matches</button>} />)
    expect(screen.getByRole('button', { name: 'All matches' })).toBeInTheDocument()
  })
})
