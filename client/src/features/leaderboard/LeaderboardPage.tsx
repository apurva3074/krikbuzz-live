import { useEffect, useEffectEvent, useId, useState } from 'react'
import { defaultLeaderboardMatch } from './defaultMatch'
import { matchHash } from '../../app/navigation'
import { useAuth } from '../auth/useAuth'
import { type LoadMatches, useMatchList } from '../home/useMatchList'
import { LeaderboardCard } from '../predictions/components/LeaderboardCard'
import { defaultPredictionsApi, type PredictionsApi } from '../predictions/predictions.api'
import type { Leaderboard } from '../predictions/predictions.types'
import type { LeaderboardState } from '../predictions/usePredictions'

export interface LeaderboardPageProps {
  /** Injectable for tests; defaults to `GET /api/matches`. */
  loadMatches?: LoadMatches
  /** Injectable for tests; defaults to the real predictions API. */
  api?: PredictionsApi
  /** How often a live match's leaderboard is re-read; 0 turns it off. */
  refreshMs?: number
}

/** `#/leaderboard`: one match's prediction leaderboard (public), with a match picker. */
export function LeaderboardPage({ loadMatches, api = defaultPredictionsApi, refreshMs = 30_000 }: LeaderboardPageProps) {
  const { state, retry } = useMatchList(loadMatches, 0)
  const [chosenId, setChosenId] = useState<string | null>(null)
  const selectId = useId()

  const matches = state.kind === 'ready' ? state.matches : []
  const selected = matches.find((m) => m.id === chosenId) ?? defaultLeaderboardMatch(matches)

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <h2 className="text-3xl font-bold tracking-tight text-white">Leaderboard</h2>
        <p className="max-w-prose text-slate-300">Points from predicting the runs in each over: 10 for the right range, 3 for the one next to it.</p>
      </div>

      {state.kind === 'loading' && <p className="text-slate-400">Loading matches…</p>}
      {state.kind === 'error' && (
        <div role="alert" className="flex flex-wrap items-center gap-3 text-rose-300">
          <span>The matches could not be loaded.</span>
          <button type="button" onClick={retry} className="rounded-md border border-rose-700 px-3 py-1 font-medium hover:bg-rose-950">
            Try again
          </button>
        </div>
      )}
      {state.kind === 'ready' && selected === null && <p className="text-slate-400">No matches are available.</p>}

      {selected !== null && (
        <>
          <div className="flex flex-wrap items-center gap-3">
            <label htmlFor={selectId} className="text-sm font-medium text-slate-300">
              Match
            </label>
            <select
              id={selectId}
              value={selected.id}
              onChange={(event) => setChosenId(event.target.value)}
              className="min-h-11 rounded-md border border-slate-700 bg-slate-900 px-3 text-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
            >
              {matches.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name} ({m.status === 'LIVE' ? 'Live' : m.status === 'UPCOMING' ? 'Upcoming' : 'Completed'})
                </option>
              ))}
            </select>
            <a href={matchHash(selected.id)} className="text-sm font-medium text-emerald-400 underline underline-offset-4 hover:text-emerald-300">
              {selected.status === 'LIVE' ? 'Predict the next over' : 'Open in the Match Centre'}
            </a>
          </div>
          <MatchLeaderboard key={selected.id} matchId={selected.id} api={api} refreshMs={selected.status === 'LIVE' ? refreshMs : 0} />
        </>
      )}
    </div>
  )
}

/** One match's leaderboard, re-read every `refreshMs`; a response never replaces a newer one (asOfSeq). */
function MatchLeaderboard({ matchId, api, refreshMs }: { matchId: string; api: PredictionsApi; refreshMs: number }) {
  const { state: auth } = useAuth()
  const [board, setBoard] = useState<LeaderboardState>({ board: null, error: null })
  const [request, setRequest] = useState(0)
  const load = useEffectEvent((signal: AbortSignal) => api.leaderboard(matchId, { signal }))

  useEffect(() => {
    const controller = new AbortController()
    load(controller.signal).then(
      (next: Leaderboard) => {
        if (controller.signal.aborted) return
        setBoard((s) => (s.board !== null && s.board.asOfSeq > next.asOfSeq ? { ...s, error: null } : { board: next, error: null }))
      },
      (error: unknown) => {
        if (!controller.signal.aborted) setBoard((s) => ({ ...s, error }))
      },
    )
    return () => controller.abort()
  }, [request])

  useEffect(() => {
    if (refreshMs <= 0) return
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'hidden') setRequest((n) => n + 1)
    }, refreshMs)
    return () => window.clearInterval(timer)
  }, [refreshMs])

  return <LeaderboardCard state={board} currentUserId={auth.status === 'authenticated' ? auth.user.id : null} />
}
