import { render, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import {
  dotBallScript,
  LAST_WICKET_SCRIPT,
  LAST_WICKET_START,
  openingBalls,
  OPENING_START,
  scriptInnings,
  SECOND_INNINGS_SCRIPT,
  SECOND_INNINGS_START,
} from '../../../test/fixtures/innings'
import { RECENT_OVERS_SHOWN, RecentDeliveries } from './RecentDeliveries'

const balls = openingBalls()

describe('RecentDeliveries', () => {
  it('handles an empty history', () => {
    render(<RecentDeliveries balls={[]} />)
    expect(screen.getByText('No deliveries yet.')).toBeInTheDocument()
    expect(screen.queryByRole('list', { name: 'Overs' })).not.toBeInTheDocument()
  })

  it('labels the content as generated from ball events, not commentary', () => {
    render(<RecentDeliveries balls={balls} />)
    expect(screen.getByText('Generated from ball events')).toBeInTheDocument()
  })

  it('shows the deliveries in chronological order, grouped by over', () => {
    render(<RecentDeliveries balls={balls} />)
    const overs = within(screen.getByRole('list', { name: 'Overs' })).getAllByRole('listitem').filter((item) => item.parentElement?.getAttribute('aria-label') === 'Overs')
    expect(overs.map((over) => over.firstElementChild?.textContent)).toEqual(['Over 1', 'Over 2'])
    const first = within(screen.getByRole('list', { name: 'Over 1' })).getAllByRole('listitem')
    expect(first.map((chip) => chip.textContent)).toEqual(['1', '•', 'Wd', '4', '2Nb', '1Lb', '2', '1B'])
    const second = within(screen.getByRole('list', { name: 'Over 2' })).getAllByRole('listitem')
    expect(second.map((chip) => chip.textContent)).toEqual(['W', 'W', '2Wd'])
  })

  it('distinguishes wickets, boundaries and extras', () => {
    render(<RecentDeliveries balls={balls} />)
    expect(screen.getByRole('listitem', { name: '1.1: Wicket: caught' })).toHaveAttribute('data-kind', 'wicket')
    expect(screen.getByRole('listitem', { name: '0.3: Four' })).toHaveAttribute('data-kind', 'boundary')
    expect(screen.getByRole('listitem', { name: '0.3: Wide, 1 run' })).toHaveAttribute('data-kind', 'extra')
    expect(screen.getByRole('listitem', { name: '0.6: Bye, 1 run' })).toHaveAttribute('data-kind', 'extra')
  })

  it('describes the latest delivery from its fields', () => {
    render(<RecentDeliveries balls={balls.slice(0, 10)} />)
    expect(screen.getByLabelText('Latest delivery')).toHaveTextContent('1.2 Hawks Player 10 to Comets Player 3: 1 run · Wicket: run out (Comets Player 1 run out)')
  })

  it('handles missing player names', () => {
    render(<RecentDeliveries balls={openingBalls(() => null).slice(0, 9)} />)
    expect(screen.getByLabelText('Latest delivery')).toHaveTextContent('Unknown bowler to unknown batter: Wicket: caught (Batter (name unavailable) caught)')
  })

  it(`shows only the last ${RECENT_OVERS_SHOWN} overs`, () => {
    const many = scriptInnings(OPENING_START, dotBallScript(30, ['team1-p01', 'team1-p02'], ['team2-p11', 'team2-p10']))
    render(<RecentDeliveries balls={many} />)
    expect(screen.queryByRole('list', { name: 'Over 1' })).not.toBeInTheDocument()
    expect(['Over 2', 'Over 3', 'Over 4', 'Over 5'].map((name) => screen.getByRole('list', { name }))).toHaveLength(4)
  })

  it('names the innings when the deliveries span two', () => {
    const across = [...scriptInnings(LAST_WICKET_START, LAST_WICKET_SCRIPT), ...scriptInnings(SECOND_INNINGS_START, SECOND_INNINGS_SCRIPT)]
    render(<RecentDeliveries balls={across} />)
    expect(screen.getByText(/Inn 1 · Over 11/)).toBeInTheDocument()
    expect(screen.getByText(/Inn 2 · Over 1/)).toBeInTheDocument()
  })

  it('wraps the delivery chips instead of overflowing on narrow screens', () => {
    render(<RecentDeliveries balls={balls} />)
    expect(screen.getByRole('list', { name: 'Over 1' })).toHaveClass('flex-wrap', 'min-w-0')
  })
})
