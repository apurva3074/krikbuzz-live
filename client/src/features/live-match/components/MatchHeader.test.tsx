import { render, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { DEMO_MATCH, sessionState } from '../../../test/fixtures/session'
import { MatchHeader } from './MatchHeader'

describe('MatchHeader', () => {
  it('shows a live match: name, status, teams, innings and batting side', () => {
    render(<MatchHeader name="Krikbuzz Live Demo Match" status="LIVE" teams={DEMO_MATCH.teams} innings={1} battingTeamId="team1" sessionState={sessionState({ connection: { kind: 'live' } })} />)
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('Krikbuzz Live Demo Match')
    expect(screen.getByText('In progress')).toBeInTheDocument()
    const teams = within(screen.getByRole('list', { name: 'Teams' })).getAllByRole('listitem')
    expect(teams[0]).toHaveTextContent('COMCoastal Comets')
    expect(teams[0]).toHaveTextContent('batting')
    expect(teams[1]).toHaveTextContent('HAWHighland Hawks')
    expect(teams[1]).not.toHaveTextContent('batting')
    expect(screen.getByText(/Innings 1/)).toHaveTextContent('Innings 1 · Coastal Comets batting')
  })

  it('shows an upcoming match without an innings line', () => {
    render(<MatchHeader name="Upcoming" status="UPCOMING" teams={DEMO_MATCH.teams} innings={null} battingTeamId={null} sessionState={null} />)
    expect(screen.getByText('Upcoming', { selector: 'span' })).toBeInTheDocument()
    expect(screen.queryByText(/Innings/)).not.toBeInTheDocument()
    expect(screen.queryByText('batting')).not.toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('Connecting…')
  })

  it('shows a completed match', () => {
    render(<MatchHeader name="Cup Final" status="COMPLETED" teams={DEMO_MATCH.teams} innings={2} battingTeamId="team2" sessionState={null} />)
    expect(screen.getByText('Completed')).toBeInTheDocument()
    expect(screen.getByText(/Innings 2/)).toHaveTextContent('Innings 2 · Highland Hawks batting')
  })

  it('leaves out the team list when the match has no teams', () => {
    render(<MatchHeader name="No teams" status="LIVE" teams={[]} innings={1} battingTeamId={null} sessionState={null} />)
    expect(screen.queryByRole('list', { name: 'Teams' })).not.toBeInTheDocument()
    expect(screen.getByText('Innings 1')).toBeInTheDocument()
  })
})
