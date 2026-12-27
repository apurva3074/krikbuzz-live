import { render, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { parseMatchListResponse } from '../../api/matches.parse'
import { matchPayload, unscoredMatchPayload } from '../../test/fixtures/matches'
import { HomePage } from './HomePage'

describe('HomePage', () => {
  it('features the first live match, and lists what is coming up', async () => {
    const matches = parseMatchListResponse({ matches: [matchPayload(), unscoredMatchPayload()] })
    render(<HomePage loadMatches={() => Promise.resolve(matches)} refreshMs={0} />)

    expect(await screen.findByText('42/2')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Watch this match' })).toHaveAttribute('href', '#/matches/demo')
    expect(screen.getByText('Coastal Comets batting, 6.0 overs bowled')).toBeInTheDocument()
    const upcoming = screen.getByRole('region', { name: 'Coming up' })
    expect(within(upcoming).getByRole('link', { name: /Coastal Comets v Highland Hawks/ })).toHaveAttribute('href', '#/matches/upcoming')
    expect(within(screen.getByRole('region', { name: 'Results' })).getByText('No results yet.')).toBeInTheDocument()
  })

  it('explains the three steps of a prediction above the account comparison', async () => {
    render(<HomePage loadMatches={() => Promise.resolve([])} refreshMs={0} />)
    const steps = screen.getByRole('region', { name: 'Call the next over before it’s bowled' })
    expect(within(steps).getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual(['Pick a range', 'It locks on ball one', 'See if you called it'])
    expect(within(steps).getByRole('link', { name: 'Make a prediction' })).toHaveAttribute('href', '#/predictions')
    const join = screen.getByRole('region', { name: 'Watch without an account. Join in with one.' })
    expect(steps.compareDocumentPosition(join) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('says when nothing is live', async () => {
    render(<HomePage loadMatches={() => Promise.resolve([])} refreshMs={0} />)
    expect(await screen.findByText('No matches are live right now.')).toBeInTheDocument()
  })

  it('lists what every match includes under the hero buttons', () => {
    render(<HomePage loadMatches={() => Promise.resolve([])} refreshMs={0} />)
    const hero = screen.getByRole('region', { name: 'Call the next over before it’s bowled.' })
    expect(within(hero).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      'AI commentary on every ball',
      'A leaderboard for each match',
      'Chat with other fans',
    ])
  })
})
