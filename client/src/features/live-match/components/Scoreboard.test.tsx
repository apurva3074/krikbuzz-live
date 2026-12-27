import { render, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { DEMO_MATCH } from '../../../test/fixtures/session'
import { Scoreboard } from './Scoreboard'

const comets = DEMO_MATCH.teams[0]!
const hawks = DEMO_MATCH.teams[1]!
const limits = { maxLegalBalls: 120, maxWickets: 10 }

function stat(label: string) {
  return within(screen.getByRole('region', { name: 'Score' })).getByText(label).nextElementSibling
}

describe('Scoreboard', () => {
  it('shows runs/wickets, overs and run rate from the score', () => {
    render(<Scoreboard score={{ innings: 1, runs: 42, wickets: 2, legalBalls: 36, runRate: 7 }} battingTeam={comets} target={null} limits={null} />)
    expect(screen.getByText('42/2')).toBeInTheDocument()
    expect(screen.getByText('COM')).toBeInTheDocument()
    expect(stat('Overs')).toHaveTextContent('6.0')
    expect(stat('Run rate')).toHaveTextContent('7.00')
    expect(screen.queryByText('Target')).not.toBeInTheDocument()
  })

  it('shows the total overs once the limits are known', () => {
    render(<Scoreboard score={{ innings: 1, runs: 12, wickets: 0, legalBalls: 6, runRate: 12 }} battingTeam={comets} target={null} limits={limits} />)
    expect(screen.getByText('Overs').nextElementSibling).toHaveTextContent('1.0 of 20')
  })

  it('shows no invented score when there is none', () => {
    render(<Scoreboard score={null} battingTeam={null} target={null} limits={null} />)
    expect(screen.getByText('No score yet')).toBeInTheDocument()
    expect(screen.queryByText(/\d+\/\d+/)).not.toBeInTheDocument()
  })

  it('shows the target and the chase when the limits are known', () => {
    render(<Scoreboard score={{ innings: 2, runs: 30, wickets: 3, legalBalls: 60, runRate: 3 }} battingTeam={hawks} target={58} limits={limits} />)
    expect(stat('Target')).toHaveTextContent('58')
    expect(stat('Required rate')).toHaveTextContent('2.80')
    expect(screen.getByText('Need 28 runs from 60 balls')).toBeInTheDocument()
  })

  it('without the limits, shows the runs needed but no rate', () => {
    render(<Scoreboard score={{ innings: 2, runs: 57, wickets: 3, legalBalls: 60, runRate: 5.7 }} battingTeam={hawks} target={58} limits={null} />)
    expect(screen.getByText('Need 1 run')).toBeInTheDocument()
    expect(screen.queryByText('Required rate')).not.toBeInTheDocument()
  })

  it('reports a reached target', () => {
    render(<Scoreboard score={{ innings: 2, runs: 60, wickets: 3, legalBalls: 61, runRate: 5.9 }} battingTeam={hawks} target={58} limits={limits} />)
    expect(screen.getByText('Target reached')).toBeInTheDocument()
    expect(screen.queryByText('Required rate')).not.toBeInTheDocument()
  })

  it('hides the target in a first innings', () => {
    render(<Scoreboard score={{ innings: 1, runs: 30, wickets: 3, legalBalls: 60, runRate: 3 }} battingTeam={comets} target={null} limits={limits} />)
    expect(screen.queryByText('Target')).not.toBeInTheDocument()
    expect(screen.queryByText(/^Need/)).not.toBeInTheDocument()
  })
})
