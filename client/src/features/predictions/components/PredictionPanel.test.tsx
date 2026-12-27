import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { ApiError } from '../../../api/http'
import { authSetup, TOKEN } from '../../../test/fixtures/auth'
import { openingBalls } from '../../../test/fixtures/innings'
import { fakePredictionsApi, leaderboard, leaderboardChannel, leaderboardMessage, prediction } from '../../../test/fixtures/predictions'
import { DEMO_MATCH, demoLiveState, sessionState } from '../../../test/fixtures/session'
import { AuthProvider } from '../../auth/AuthProvider'
import type { LiveSessionSnapshot } from '../../live-match/hooks/liveSessionStore'
import { liveMatchReducer } from '../../live-match/state/liveMatchReducer'
import { PredictionPanel } from './PredictionPanel'

const flush = () => act(async () => {})

function snapshotWith(balls: number[] = []): LiveSessionSnapshot {
  let live = demoLiveState()
  for (const seq of balls) live = liveMatchReducer(live, { type: 'ball', event: openingBalls()[seq - 1] })
  return { matchId: 'demo', state: sessionState({ live, connection: { kind: 'live' } }) }
}

async function renderPanel(options: { signedIn?: boolean; api?: ReturnType<typeof fakePredictionsApi>; snapshot?: LiveSessionSnapshot } = {}) {
  const auth = authSetup({ token: options.signedIn ? TOKEN : null })
  const api = options.api ?? fakePredictionsApi()
  const channel = leaderboardChannel()
  const props = { match: DEMO_MATCH, subscribeLeaderboard: channel.subscribe, api }
  const view = render(
    <AuthProvider store={auth.store}>
      <PredictionPanel {...props} snapshot={options.snapshot ?? snapshotWith()} />
    </AuthProvider>,
  )
  await flush()
  const rerender = async (snapshot: LiveSessionSnapshot) => {
    view.rerender(
      <AuthProvider store={auth.store}>
        <PredictionPanel {...props} snapshot={snapshot} />
      </AuthProvider>,
    )
    await flush()
  }
  return { auth, api, channel, rerender }
}

const bucketButton = (bucket: string) => screen.getByRole('button', { name: new RegExp(`^${bucket.replace('+', '\\+')}`) })

describe('PredictionPanel: anonymous visitors', () => {
  it('shows the feature with the three buckets, requires login, and links to Login', async () => {
    const { api } = await renderPanel()
    expect(screen.getByRole('heading', { name: 'Predict the over' })).toBeInTheDocument()
    expect(screen.getByText('How many runs off over 2?')).toBeInTheDocument()
    for (const bucket of ['0-5', '6-10', '11+']) expect(bucketButton(bucket)).toBeDisabled()
    expect(screen.getByRole('link', { name: 'Log in to predict' })).toHaveAttribute('href', '#/login?next=%2Fpredictions')
    expect(api.mine).not.toHaveBeenCalled()
    expect(api.submit).not.toHaveBeenCalled()
  })

  it('shows the public leaderboard', async () => {
    const api = fakePredictionsApi({ board: leaderboard(8, [{ rank: 1, userId: 'u2', name: 'Ben', points: 13 }]) })
    await renderPanel({ api })
    const board = screen.getByRole('list', { name: 'Leaderboard' })
    expect(within(board).getByText('Ben')).toBeInTheDocument()
    expect(within(board).getByText('13 pts')).toBeInTheDocument()
  })
})

describe('PredictionPanel: authenticated users', () => {
  it('submits the chosen bucket for the next eligible over and shows it selected', async () => {
    const { api } = await renderPanel({ signedIn: true })
    expect(bucketButton('6-10')).toBeEnabled()
    await userEvent.click(bucketButton('6-10'))
    expect(api.submit).toHaveBeenCalledWith('demo', { innings: 1, over: 1, bucket: '6-10' })
    expect(bucketButton('6-10')).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByText(/Prediction saved/)).toHaveTextContent('Prediction saved: 6-10. It locks when the over starts.')
    for (const bucket of ['0-5', '6-10', '11+']) expect(bucketButton(bucket)).toBeDisabled() // one per over
  })

  it('shows a prediction made earlier (e.g. before a reload) as selected', async () => {
    const api = fakePredictionsApi({ mine: [prediction({ over: 1, bucket: '11+' })] })
    await renderPanel({ signedIn: true, api })
    expect(bucketButton('11+')).toHaveAttribute('aria-pressed', 'true')
  })

  it('locks the prediction once its over begins and offers the following over', async () => {
    const api = fakePredictionsApi({ mine: [prediction({ over: 1, bucket: '0-5' })] })
    const { rerender } = await renderPanel({ signedIn: true, api })
    await rerender(snapshotWith([9])) // the first ball of over 2 arrives
    expect(screen.getByText(/Locked:/)).toHaveTextContent('Locked: Innings 1, over 2 is being bowled. You picked 0-5.')
    expect(screen.getByText('How many runs off over 3?')).toBeInTheDocument()
    expect(bucketButton('0-5')).toHaveAttribute('aria-pressed', 'false')
    expect(bucketButton('0-5')).toBeEnabled()
  })

  it('shows the result and points after settlement, refreshed by the leaderboard message', async () => {
    const api = fakePredictionsApi({ mine: [prediction({ over: 0, bucket: '6-10' })] })
    const { channel } = await renderPanel({ signedIn: true, api })
    expect(screen.getByRole('list', { name: 'Your predictions' })).toHaveTextContent('Awaiting result')

    api.state.mine = [prediction({ over: 0, bucket: '6-10', status: 'SETTLED', actualRuns: 12, points: 3, settledAt: '2026-12-27T09:05:00.000Z' })]
    await act(async () => channel.emit(leaderboardMessage(16, [{ rank: 1, userId: 'user-asha', name: 'Asha', points: 3 }])))
    await flush()
    const mine = screen.getByRole('list', { name: 'Your predictions' })
    expect(mine).toHaveTextContent('Innings 1, over 1 · picked 6-10')
    expect(mine).toHaveTextContent('12 runs · +3 points')
  })

  it('shows void predictions', async () => {
    const api = fakePredictionsApi({ mine: [prediction({ over: 0, status: 'VOID', settledAt: '2026-12-27T09:05:00.000Z' })] })
    await renderPanel({ signedIn: true, api })
    expect(screen.getByRole('list', { name: 'Your predictions' })).toHaveTextContent('Void: the over was not bowled')
  })

  it('explains a refusal (the over started meanwhile)', async () => {
    const api = fakePredictionsApi()
    api.submit.mockRejectedValueOnce(new ApiError({ kind: 'http', status: 409, code: 'OVER_STARTED', message: 'closed', retryable: false }))
    await renderPanel({ signedIn: true, api })
    await userEvent.click(bucketButton('0-5'))
    expect(screen.getByRole('alert')).toHaveTextContent('Too late: innings 1, over 2 has already started.')
  })
})

describe('PredictionPanel: live leaderboard', () => {
  it('applies leaderboard messages, ignores older ones, and highlights the user', async () => {
    const { channel } = await renderPanel({ signedIn: true })
    await act(async () => channel.emit(leaderboardMessage(20, [{ rank: 1, userId: 'user-asha', name: 'Asha', points: 10 }])))
    let board = screen.getByRole('list', { name: 'Leaderboard' })
    expect(within(board).getByText(/Asha/).closest('li')).toHaveAttribute('aria-current', 'true')
    expect(board).toHaveTextContent('10 pts')

    await act(async () => channel.emit(leaderboardMessage(14, [{ rank: 1, userId: 'u2', name: 'Stale', points: 99 }])))
    board = screen.getByRole('list', { name: 'Leaderboard' })
    expect(board).not.toHaveTextContent('Stale')

    await act(async () =>
      channel.emit(
        leaderboardMessage(26, [
          { rank: 1, userId: 'u2', name: 'Ben', points: 13 },
          { rank: 2, userId: 'user-asha', name: 'Asha', points: 10 },
        ]),
      ),
    )
    expect(screen.getByRole('list', { name: 'Leaderboard' }).querySelectorAll('li')).toHaveLength(2)
  })

  it('re-reads the leaderboard over REST after the socket reconnects', async () => {
    const { api, rerender } = await renderPanel()
    expect(api.leaderboard).toHaveBeenCalledTimes(1)
    const reconnecting = snapshotWith()
    await rerender({ ...reconnecting, state: { ...reconnecting.state, connection: { kind: 'connecting', since: 8 } } })
    await rerender(snapshotWith()) // a new live connection
    expect(api.leaderboard).toHaveBeenCalledTimes(2)
  })
})
