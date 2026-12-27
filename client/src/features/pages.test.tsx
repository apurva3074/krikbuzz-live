/** The Leaderboard, Profile and Admin pages, each with injected APIs. */
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { parseMatchListResponse } from '../api/matches.parse'
import type { Match } from '../api/types/match'
import { ASHA, TOKEN, authSetup, httpError } from '../test/fixtures/auth'
import { ballPayload, matchPayload, unscoredMatchPayload } from '../test/fixtures/matches'
import { fakePredictionsApi, leaderboard, prediction } from '../test/fixtures/predictions'
import { AdminPage } from './admin/AdminPage'
import type { AdminApi } from './admin/admin.api'
import type { AuthUser } from './auth/auth.types'
import { AuthProvider } from './auth/AuthProvider'
import { LeaderboardPage } from './leaderboard/LeaderboardPage'
import { ProfilePage } from './profile/ProfilePage'

const matches: Match[] = parseMatchListResponse({
  matches: [
    unscoredMatchPayload({ id: 'old', name: 'Old Final', status: 'COMPLETED' }),
    matchPayload(),
    unscoredMatchPayload({ id: 'next', name: 'Next Up' }),
  ],
})
const loadMatches = () => Promise.resolve(matches)

function renderAs(user: AuthUser | null, ui: ReactNode) {
  const { store } = authSetup(user === null ? { token: null } : { token: TOKEN, api: { getMe: async () => user } })
  return render(<AuthProvider store={store}>{ui}</AuthProvider>)
}

describe('LeaderboardPage', () => {
  it('opens on the live match, highlights the signed-in user, and switches matches', async () => {
    const api = fakePredictionsApi({
      board: leaderboard(39, [
        { rank: 1, userId: 'user-ravi', name: 'Ravi', points: 23 },
        { rank: 2, userId: ASHA.id, name: 'Asha', points: 13 },
      ]),
    })
    renderAs(ASHA, <LeaderboardPage loadMatches={loadMatches} api={api} refreshMs={0} />)

    const board = await screen.findByRole('table', { name: 'Leaderboard' })
    const [, first, second] = within(board).getAllByRole('row')
    expect(first).toHaveTextContent('1Ravi23')
    expect(second).toHaveTextContent('2AshaYou13')
    expect(second).toHaveAttribute('aria-current', 'true')
    expect(api.leaderboard).toHaveBeenCalledWith('demo', expect.anything())
    const place = screen.getByRole('region', { name: 'Your place' })
    expect(place).toHaveTextContent('2nd13 pts')
    expect(place).toHaveTextContent('10 points behind Ravi.')
    expect(screen.getByRole('link', { name: 'Predict the next over' })).toHaveAttribute('href', '#/matches/demo')

    await userEvent.selectOptions(screen.getByLabelText('Match'), 'old')
    expect(api.leaderboard).toHaveBeenLastCalledWith('old', expect.anything())
    expect(screen.getByRole('link', { name: 'Open in the Match Centre' })).toHaveAttribute('href', '#/matches/old')
  })

  it('sums every started match for the all-time table, and invites a visitor to log in', async () => {
    const api = fakePredictionsApi({ board: leaderboard(10, [{ rank: 1, userId: 'user-ravi', name: 'Ravi', points: 23 }]) })
    renderAs(null, <LeaderboardPage loadMatches={loadMatches} api={api} refreshMs={0} />)
    await screen.findByRole('table', { name: 'Leaderboard' })
    expect(screen.getByRole('region', { name: 'Your place' })).toHaveTextContent('Where would you rank?')
    expect(screen.getByRole('link', { name: 'Log in' })).toHaveAttribute('href', '#/login?next=%2Fleaderboard')

    await userEvent.click(screen.getByRole('button', { name: 'All time' }))
    // The fake serves the same board for both started matches ('old' and 'demo'); the upcoming one is not asked.
    expect(await screen.findByText('1 fan across 2 matches')).toBeInTheDocument()
    expect(within(screen.getByRole('table', { name: 'Leaderboard' })).getAllByRole('row')[1]).toHaveTextContent('1Ravi46')
    expect(api.leaderboard.mock.calls.map(([id]) => id)).not.toContain('next')
  })

  it('says when the leaderboard cannot be loaded', async () => {
    const api = fakePredictionsApi()
    api.leaderboard.mockRejectedValue(new Error('down'))
    renderAs(null, <LeaderboardPage loadMatches={loadMatches} api={api} refreshMs={0} />)
    expect(await screen.findByText('The leaderboard could not be loaded.')).toBeInTheDocument()
  })
})

describe('ProfilePage', () => {
  it('asks a visitor to log in, returning to the profile', async () => {
    renderAs(null, <ProfilePage loadMatches={loadMatches} api={fakePredictionsApi()} />)
    expect(await screen.findByText('Log in to see your profile.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Log in' })).toHaveAttribute('href', '#/login?next=%2Fprofile')
    expect(screen.getByRole('link', { name: 'Create a free account' })).toHaveAttribute('href', '#/signup?next=%2Fprofile')
  })

  it('shows the account and the prediction record of the matches that have started', async () => {
    const api = fakePredictionsApi({
      mine: [
        prediction({ over: 3, status: 'PENDING' }),
        prediction({ over: 2, status: 'SETTLED', points: 10, actualRuns: 8 }),
        prediction({ over: 1, status: 'SETTLED', points: 3, actualRuns: 12 }),
      ],
    })
    renderAs(ASHA, <ProfilePage loadMatches={loadMatches} api={api} />)

    expect(await screen.findByRole('heading', { level: 2, name: 'Asha' })).toBeInTheDocument()
    const account = screen.getByRole('region', { name: 'Account' })
    expect(within(account).getByText('asha@example.com')).toBeInTheDocument()
    expect(within(account).getByText('Fan')).toBeInTheDocument()
    expect(within(account).getByText('December 2026')).toBeInTheDocument()
    expect(within(account).getByRole('button', { name: 'Log out' })).toBeInTheDocument()

    // The fake returns the same predictions for both started matches; the upcoming one is not asked.
    expect(await screen.findByText('points in all')).toBeInTheDocument()
    expect(api.mine.mock.calls.map(([id]) => id).sort()).toEqual(['demo', 'old'])
    const totals = screen.getByLabelText('Your totals')
    expect(totals).toHaveTextContent('calls made6')
    expect(totals).toHaveTextContent('of finished calls right50%')

    const row = screen.getAllByRole('row').find((r) => r.querySelector('a[href="#/matches/demo"]'))!
    // Date, calls, right, next to it, points, rank.
    expect(within(row).getAllByRole('cell').map((c) => c.textContent).slice(1)).toEqual(['3', '1', '1', '13', '–'])
    expect(screen.getByRole('region', { name: 'This match' })).toHaveTextContent('You called 6–10 for over 4')
    expect(within(screen.getByRole('region', { name: 'Recent calls' })).getAllByRole('listitem')).toHaveLength(6)
  })

  it('invites a user without predictions to make one', async () => {
    renderAs(ASHA, <ProfilePage loadMatches={loadMatches} api={fakePredictionsApi()} />)
    expect(await screen.findByRole('heading', { name: 'No calls yet' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Make your first call' })).toHaveAttribute('href', '#/matches')
  })
})

describe('AdminPage', () => {
  const adminApi = (simulate: AdminApi['simulate']) => ({ simulate: vi.fn(simulate) })

  it('is refused to a fan, and asks a visitor to log in', async () => {
    const { unmount } = renderAs(ASHA, <AdminPage loadMatches={loadMatches} api={adminApi(async () => ballPayload(40))} />)
    expect(await screen.findByRole('alert')).toHaveTextContent('The admin console is only for admins.')
    unmount()

    renderAs(null, <AdminPage loadMatches={loadMatches} api={adminApi(async () => ballPayload(40))} />)
    expect(await screen.findByRole('link', { name: 'Log in' })).toHaveAttribute('href', '#/login?next=%2Fadmin')
  })

  it('lets an admin bowl the next ball of a live match, and reports a failure', async () => {
    const api = adminApi(async () => ballPayload(40, { over: 6, ballInOver: 4, runsBat: 4, totalRuns: 4 }))
    const load = vi.fn(loadMatches)
    renderAs({ ...ASHA, role: 'ADMIN' }, <AdminPage loadMatches={load} api={api} />)

    const bowl = await screen.findByRole('button', { name: 'Bowl the next ball, Krikbuzz Live Demo Match' })
    expect(screen.getByRole('button', { name: 'Bowl the next ball, Old Final' })).toBeDisabled()

    await userEvent.click(bowl)
    expect(api.simulate).toHaveBeenCalledWith('demo')
    expect(await screen.findByText(/^Ball 6\.4: /)).toBeInTheDocument()
    expect(load).toHaveBeenCalledTimes(2)

    api.simulate.mockRejectedValueOnce(httpError(503, 'SIMULATOR_UNAVAILABLE'))
    await userEvent.click(bowl)
    expect(await screen.findByText('The simulator is busy or unavailable. Try again in a few seconds.')).toBeInTheDocument()
  })
})
