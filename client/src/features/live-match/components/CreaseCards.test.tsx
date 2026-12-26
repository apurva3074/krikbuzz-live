import { render, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { testPlayerName } from '../../../test/fixtures/innings'
import { BattingCard, BowlingCard } from './CreaseCards'

const names = {
  'team1-p03': testPlayerName('team1-p03'),
  'team1-p04': testPlayerName('team1-p04'),
  'team2-p10': testPlayerName('team2-p10'),
}

describe('BattingCard', () => {
  it('shows the striker and non-striker, clearly marked', () => {
    render(<BattingCard crease={{ strikerId: 'team1-p03', nonStrikerId: 'team1-p04', bowlerId: 'team2-p10' }} names={names} />)
    const striker = screen.getByRole('listitem', { name: 'Striker' })
    expect(striker).toHaveTextContent('Comets Player 3')
    expect(striker).toHaveTextContent('On strike')
    expect(screen.getByRole('listitem', { name: 'Non-striker' })).toHaveTextContent('Comets Player 4')
  })

  it('shows an unknown name as unavailable, with the id the backend sent', () => {
    render(<BattingCard crease={{ strikerId: 'team1-p05', nonStrikerId: 'team1-p04', bowlerId: null }} names={names} />)
    const striker = screen.getByRole('listitem', { name: 'Striker' })
    expect(within(striker).getByText('Name unavailable')).toBeInTheDocument()
    expect(within(striker).getByText('team1-p05')).toBeInTheDocument()
  })

  it('has an empty state when the batters are not known', () => {
    render(<BattingCard crease={null} names={names} />)
    expect(screen.getByText('The batters are shown with the next delivery.')).toBeInTheDocument()
    expect(screen.queryByRole('listitem')).not.toBeInTheDocument()
  })

  it('shows no invented batting figures', () => {
    render(<BattingCard crease={{ strikerId: 'team1-p03', nonStrikerId: 'team1-p04', bowlerId: null }} names={names} />)
    expect(screen.getByRole('region', { name: 'Batting' })).not.toHaveTextContent(/\d+\s*\(\d+\)/)
  })
})

describe('BowlingCard', () => {
  it('shows the bowler of the over in progress', () => {
    render(<BowlingCard crease={{ strikerId: 'team1-p03', nonStrikerId: 'team1-p04', bowlerId: 'team2-p10' }} names={names} />)
    expect(screen.getByLabelText('Current bowler')).toHaveTextContent('Hawks Player 10')
  })

  it('between overs, says the next bowler is not known', () => {
    render(<BowlingCard crease={{ strikerId: 'team1-p03', nonStrikerId: 'team1-p04', bowlerId: null }} names={names} />)
    expect(screen.getByText('Between overs: the next bowler is not known yet.')).toBeInTheDocument()
  })

  it('without a crease, says the bowler is not known', () => {
    render(<BowlingCard crease={null} names={names} />)
    expect(screen.getByText('The bowler is not known yet.')).toBeInTheDocument()
  })

  it('shows an unknown bowler name as unavailable', () => {
    render(<BowlingCard crease={{ strikerId: 'team1-p03', nonStrikerId: 'team1-p04', bowlerId: 'team2-p07' }} names={names} />)
    expect(screen.getByLabelText('Current bowler')).toHaveTextContent('Name unavailable')
  })
})
