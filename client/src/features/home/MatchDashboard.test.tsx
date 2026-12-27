import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { parseMatchListResponse } from '../../api/matches.parse'
import type { Match } from '../../api/types/match'
import { matchPayload, unscoredMatchPayload } from '../../test/fixtures/matches'
import { MatchDashboard } from './MatchDashboard'

const FORMAT = { now: new Date('2026-12-27T10:00:00.000Z'), timeZone: 'UTC' }

const matches: Match[] = parseMatchListResponse({
  matches: [
    matchPayload(),
    unscoredMatchPayload({ startsAt: '2026-12-27T14:30:00.000Z' }),
    unscoredMatchPayload({
      id: 'old',
      name: 'Old Final',
      status: 'COMPLETED',
      latestResult: { loopNo: 1, resultType: 'WON_BY_RUNS', winnerTeamId: 'team1', margin: 12, summary: 'Coastal Comets won by 12 runs' },
    }),
  ],
})

const section = (name: RegExp) => screen.getByRole('region', { name })

describe('MatchDashboard', () => {
  it('shows Live, Upcoming and Completed sections of match cards', async () => {
    render(<MatchDashboard loadMatches={() => Promise.resolve(matches)} refreshMs={0} formatOptions={FORMAT} />)

    const live = await screen.findByRole('region', { name: /^Live, 1 match/ })
    expect(within(live).getByText('42/2')).toBeInTheDocument()
    expect(within(live).getByText('6.0 ov')).toBeInTheDocument()
    expect(within(live).getByText('Yet to bat')).toBeInTheDocument()
    expect(within(live).getByText('T20 · Krikbuzz Oval')).toBeInTheDocument()
    expect(within(live).getByRole('link', { name: 'Follow live, Coastal Comets v Highland Hawks' })).toHaveAttribute('href', '#/matches/demo')

    const upcoming = section(/^Upcoming, 1 match/)
    expect(within(upcoming).getByText('Starts Today, 14:30')).toBeInTheDocument()
    expect(within(upcoming).getByRole('link', { name: /View match/ })).toHaveAttribute('href', '#/matches/upcoming')

    const completed = section(/^Completed, 1 match/)
    expect(within(completed).getByText('Coastal Comets won by 12 runs')).toBeInTheDocument()
    expect(within(completed).getByText('Old Final')).toBeInTheDocument()
    expect(within(completed).getByText(/Coastal Comets/, { selector: 'span' })).toHaveTextContent('(won)')
  })

  it('says when a section has no matches', async () => {
    render(<MatchDashboard loadMatches={() => Promise.resolve([])} refreshMs={0} />)
    expect(await screen.findByText('No matches are live right now.')).toBeInTheDocument()
    expect(screen.getByText('No upcoming matches yet.')).toBeInTheDocument()
    expect(screen.getByText('No results yet.')).toBeInTheDocument()
  })

  it('offers a retry when the matches cannot be loaded', async () => {
    const load = vi.fn<() => Promise<Match[]>>().mockRejectedValueOnce(new Error('down')).mockResolvedValue(matches)
    render(<MatchDashboard loadMatches={load} refreshMs={0} />)

    await userEvent.click(within(await screen.findByRole('alert')).getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('42/2')).toBeInTheDocument()
    expect(load).toHaveBeenCalledTimes(2)
  })

  it('refreshes the scores quietly, and keeps them when a refresh fails', async () => {
    const later = parseMatchListResponse({ matches: [matchPayload({ runs: 48, legalBalls: 37, lastSeq: 40 })] })
    const load = vi
      .fn<() => Promise<Match[]>>()
      .mockResolvedValueOnce(matches)
      .mockResolvedValueOnce(later)
      .mockRejectedValue(new Error('down'))
    render(<MatchDashboard loadMatches={load} refreshMs={20} />)

    expect(await screen.findByText('42/2')).toBeInTheDocument()
    expect(await screen.findByText('48/2')).toBeInTheDocument()
    expect(await screen.findByText(/Couldn’t refresh the scores|Couldn't refresh the scores/)).toBeInTheDocument()
    expect(screen.getByText('48/2')).toBeInTheDocument()
    expect(screen.queryByText('Loading matches…')).not.toBeInTheDocument()
    await waitFor(() => expect(load.mock.calls.length).toBeGreaterThanOrEqual(3))
  })
})
