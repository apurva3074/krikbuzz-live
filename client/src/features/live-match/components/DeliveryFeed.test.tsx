import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { openingBalls } from '../../../test/fixtures/innings'
import { ballPayload, ballRange } from '../../../test/fixtures/matches'
import { DeliveryFeed, FEED_LENGTH } from './DeliveryFeed'

const rows = () => within(screen.getByRole('list', { name: 'Ball by ball' })).getAllByRole('listitem')

describe('DeliveryFeed (Ball by ball)', () => {
  it('lists the latest deliveries newest first: number, matchup, result, and the commentary line', () => {
    const balls = [
      ...ballRange(0, 2),
      ballPayload(3, { runsBat: 4, totalRuns: 4, runsAfter: 6 }),
      ballPayload(4, { runsBat: 0, totalRuns: 0, runsAfter: 6, isWicket: true, wicketType: 'caught', playerOutId: 'team1-p01', playerOutName: 'Striker One', nextBatterId: 'team1-p03' }),
    ]
    render(<DeliveryFeed balls={balls} commentary={new Map([[3, 'Slapped through extra cover for four.']])} />)

    const [wicket, four, single] = rows()
    expect(wicket).toHaveTextContent('0.4 Bowler Eleven to Striker One · Wicket: caught')
    expect(wicket).toHaveTextContent('Striker One caught') // no commentary: the dismissal
    expect(four).toHaveTextContent('0.3 Bowler Eleven to Striker One · Four')
    expect(four).toHaveTextContent('Slapped through extra cover for four.')
    expect(single).toHaveTextContent('· 1 run')
    expect(single.querySelector('p')).toBeNull()
  })

  it('marks wickets, boundaries and extras', () => {
    render(<DeliveryFeed balls={openingBalls().slice(0, 7)} />)
    const kinds = rows().map((row) => row.querySelector('[data-kind]')?.getAttribute('data-kind'))
    expect(kinds).toContain('boundary')
    expect(kinds).toContain('extra')
  })

  it(`shows ${FEED_LENGTH} deliveries, and every ball on request`, async () => {
    render(<DeliveryFeed balls={ballRange(0, FEED_LENGTH + 4)} />)
    expect(rows()).toHaveLength(FEED_LENGTH)
    await userEvent.click(screen.getByRole('button', { name: 'See every ball' }))
    expect(rows()).toHaveLength(FEED_LENGTH + 4)
    expect(screen.getByRole('button', { name: 'Show fewer balls' })).toHaveAttribute('aria-expanded', 'true')
  })

  it('says when nothing has been bowled', () => {
    render(<DeliveryFeed balls={[]} />)
    expect(screen.getByText('No deliveries yet. They appear here as they are bowled.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'See every ball' })).toBeNull()
  })
})
