/**
 * Prediction and leaderboard data for one match. Match state is NOT kept
 * here: the over to predict is derived from the live session's state (see
 * predictionTarget.ts). Only server data lives here:
 *
 * - leaderboard: GET .../leaderboard on mount and after every (re)connection
 *   of the live socket (a `leaderboard` message missed while disconnected is
 *   never replayed), plus every `leaderboard` message; the one with the
 *   highest asOfSeq wins, so an older response never replaces newer data.
 * - mine (authenticated only): GET .../predictions/me on mount, after each
 *   `leaderboard` message (a settlement happened), and when the over moves on
 *   while one of the user's predictions is still pending.
 *
 * Mount it with a key of match id + user id: logging in or out (or switching
 * matches) starts from a clean state, and never touches the live session.
 */
import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react'
import { isApiError } from '../../api/http'
import type { LeaderboardListener } from '../live-match/hooks/liveSessionStore'
import type { ConnectionStatus } from '../live-match/live/connection'
import { defaultPredictionsApi, type PredictionsApi } from './predictions.api'
import type { Bucket, Leaderboard, Prediction } from './predictions.types'
import { type OverRef, overLabel } from './predictionTarget'

export interface UsePredictionsOptions {
  matchId: string
  /** Null while anonymous (or the sign-in is being checked). */
  userId: string | null
  connection: ConnectionStatus | null
  subscribeLeaderboard: (listener: LeaderboardListener) => () => void
  /** Changes whenever the over being predicted or bowled changes. */
  overKey: string
  api?: PredictionsApi
}

export type LeaderboardState = { board: Leaderboard | null; error: unknown | null }

export interface MineState {
  loaded: boolean
  predictions: Prediction[]
  currentLoopNo: number | null
  error: unknown | null
}

export type SubmitState = { kind: 'idle' } | { kind: 'submitting'; bucket: Bucket } | { kind: 'error'; message: string }

const newer = (current: Leaderboard | null, incoming: Leaderboard): Leaderboard =>
  current === null || incoming.asOfSeq >= current.asOfSeq ? incoming : current

function mergePrediction(list: Prediction[], prediction: Prediction): Prediction[] {
  return [prediction, ...list.filter((p) => p.id !== prediction.id)].sort(
    (a, b) => b.loopNo - a.loopNo || b.innings - a.innings || b.over - a.over,
  )
}

export function submitErrorMessage(error: unknown, ref: OverRef): string {
  if (!isApiError(error)) return 'Something went wrong. Please try again.'
  if (error.kind === 'network') return 'Could not reach the server. Check your connection and try again.'
  switch (error.code) {
    case 'OVER_STARTED':
      return `Too late: ${overLabel(ref).toLowerCase()} has already started.`
    case 'PREDICTION_EXISTS':
      return 'You have already predicted this over.'
    case 'PREDICTION_NOT_OPEN':
      return 'Predictions for this over are not open yet.'
    case 'UNAUTHENTICATED':
      return 'Your session has expired. Please log in again.'
    case 'NOT_FOUND':
      return 'This match is no longer available.'
    case 'VALIDATION_ERROR':
      return 'That over cannot be predicted.'
    default:
      return error.status !== null && error.status >= 500 ? 'The server had a problem. Please try again.' : 'The prediction could not be saved.'
  }
}

export function usePredictions({ matchId, userId, connection, subscribeLeaderboard, overKey, api = defaultPredictionsApi }: UsePredictionsOptions) {
  const [leaderboard, setLeaderboard] = useState<LeaderboardState>({ board: null, error: null })
  const [mine, setMine] = useState<MineState>({ loaded: false, predictions: [], currentLoopNo: null, error: null })
  const [submit, setSubmit] = useState<SubmitState>({ kind: 'idle' })
  /** Bumped by every leaderboard message: the user's own results may have changed. */
  const [settlements, setSettlements] = useState(0)

  // A new object for every (re)connection that went live.
  const liveConnection = connection?.kind === 'live' ? connection : null
  const leaderboardLoaded = useRef(false)
  const loadLeaderboard = useEffectEvent((signal: AbortSignal) => api.leaderboard(matchId, { signal }))
  useEffect(() => {
    // Once loaded, only a new live connection triggers a re-read (not losing the connection).
    if (liveConnection === null && leaderboardLoaded.current) return
    const controller = new AbortController()
    loadLeaderboard(controller.signal).then(
      (board) => {
        if (controller.signal.aborted) return
        leaderboardLoaded.current = true
        setLeaderboard((s) => ({ board: newer(s.board, board), error: null }))
      },
      (error: unknown) => {
        if (!controller.signal.aborted) setLeaderboard((s) => ({ board: s.board, error }))
      },
    )
    return () => controller.abort()
  }, [matchId, liveConnection])

  useEffect(
    () =>
      subscribeLeaderboard((message) => {
        if (message.matchId !== matchId) return
        setLeaderboard((s) => ({ board: newer(s.board, { matchId, asOfSeq: message.asOfSeq, entries: message.entries }), error: null }))
        setSettlements((n) => n + 1)
      }),
    [subscribeLeaderboard, matchId],
  )

  const hasPending = mine.predictions.some((p) => p.status === 'PENDING')
  // Refresh when a settlement was announced, or when the over moved on while something is pending.
  const mineRefreshKey = `${settlements}|${hasPending ? overKey : ''}`
  const loadMine = useEffectEvent((signal: AbortSignal) => api.mine(matchId, { signal }))
  useEffect(() => {
    if (userId === null) return
    const controller = new AbortController()
    loadMine(controller.signal).then(
      (result) => {
        if (!controller.signal.aborted) setMine({ loaded: true, predictions: result.predictions, currentLoopNo: result.currentLoopNo, error: null })
      },
      (error: unknown) => {
        if (!controller.signal.aborted) setMine((s) => ({ ...s, loaded: true, error }))
      },
    )
    return () => controller.abort()
  }, [matchId, userId, mineRefreshKey])

  const predict = useCallback(
    async (ref: OverRef, bucket: Bucket) => {
      setSubmit({ kind: 'submitting', bucket })
      try {
        const prediction = await api.submit(matchId, { innings: ref.innings, over: ref.over, bucket })
        setMine((s) => ({ ...s, loaded: true, predictions: mergePrediction(s.predictions, prediction), currentLoopNo: prediction.loopNo }))
        setSubmit({ kind: 'idle' })
      } catch (error) {
        setSubmit({ kind: 'error', message: submitErrorMessage(error, ref) })
        // Someone (this user in another tab) already predicted it: show that prediction.
        if (isApiError(error) && error.code === 'PREDICTION_EXISTS') setSettlements((n) => n + 1)
      }
    },
    [api, matchId],
  )

  return { leaderboard, mine, submit, predict }
}
