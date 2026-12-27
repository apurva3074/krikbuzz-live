import { useState } from 'react'
import type { Match } from '../../api/types/match'
import { matchHash } from '../../app/navigation'
import { formatOvers } from '../../lib/format'
import { RequireAuth } from '../auth/components/RequireAuth'
import { type LoadMatches, useMatchList } from '../home/useMatchList'
import { deliveryNumber, deliveryResult } from '../live-match/components/deliveryFormat'
import { type AdminApi, defaultAdminApi, simulateErrorMessage } from './admin.api'

export interface AdminPageProps {
  /** Injectable for tests; defaults to `GET /api/matches`. */
  loadMatches?: LoadMatches
  /** Injectable for tests; defaults to the real admin API. */
  api?: AdminApi
}

/** `#/admin`: the admin console (ADMIN only; the server enforces the role on every request). */
export function AdminPage(props: AdminPageProps) {
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <h2 className="text-3xl font-bold tracking-tight text-white">Admin</h2>
        <p className="max-w-prose text-slate-300">Bowl the next ball of a simulated match now, without waiting for the simulator&apos;s timer.</p>
      </div>
      <RequireAuth next="/admin" role="ADMIN" purpose="the admin console">
        {() => <MatchControls {...props} />}
      </RequireAuth>
    </div>
  )
}

type BowlState = { kind: 'idle' } | { kind: 'bowling' } | { kind: 'done'; text: string } | { kind: 'error'; text: string }

function MatchControls({ loadMatches, api = defaultAdminApi }: AdminPageProps) {
  const { state, retry, refresh } = useMatchList(loadMatches, 15_000)

  if (state.kind === 'loading') return <p className="text-slate-400">Loading matches…</p>
  if (state.kind === 'error') {
    return (
      <div role="alert" className="flex flex-wrap items-center gap-3 text-rose-300">
        <span>The matches could not be loaded.</span>
        <button type="button" onClick={retry} className="rounded-md border border-rose-700 px-3 py-1 font-medium hover:bg-rose-950">
          Try again
        </button>
      </div>
    )
  }
  if (state.matches.length === 0) return <p className="text-slate-400">No matches are available.</p>

  return (
    <ul aria-label="Matches" className="flex flex-col gap-3">
      {state.matches.map((match) => (
        <MatchControl key={match.id} match={match} api={api} onBowled={refresh} />
      ))}
    </ul>
  )
}

function MatchControl({ match, api, onBowled }: { match: Match; api: AdminApi; onBowled: () => void }) {
  const [bowl, setBowl] = useState<BowlState>({ kind: 'idle' })
  const live = match.status === 'LIVE'
  const score = match.lastSeq === null ? 'No score yet' : `${match.runs}/${match.wickets} (${formatOvers(match.legalBalls)} ov), innings ${match.innings}`

  const bowlNext = async () => {
    setBowl({ kind: 'bowling' })
    try {
      const ball = await api.simulate(match.id)
      setBowl({ kind: 'done', text: `Ball ${deliveryNumber(ball)}: ${deliveryResult(ball)}` })
      onBowled()
    } catch (error) {
      setBowl({ kind: 'error', text: simulateErrorMessage(error) })
    }
  }

  return (
    <li className="flex flex-wrap items-center gap-x-6 gap-y-3 rounded-xl border border-slate-800 bg-slate-900 p-5">
      <div className="min-w-0 flex-[1_1_240px]">
        <a href={matchHash(match.id)} className="font-semibold text-slate-100 hover:text-emerald-300 hover:underline">
          {match.name}
        </a>
        <p className="text-sm text-slate-400">
          {match.status === 'LIVE' ? 'Live' : match.status === 'UPCOMING' ? 'Upcoming' : 'Completed'} · {match.format} · {score}
        </p>
      </div>
      <div className="flex flex-[1_1_260px] flex-wrap items-center justify-end gap-3">
        <p aria-live="polite" className={`text-sm ${bowl.kind === 'error' ? 'text-rose-300' : 'text-slate-300'}`}>
          {bowl.kind === 'done' || bowl.kind === 'error' ? bowl.text : ''}
        </p>
        <button
          type="button"
          onClick={bowlNext}
          disabled={!live || bowl.kind === 'bowling'}
          aria-label={`Bowl the next ball, ${match.name}`}
          title={live ? undefined : 'Only a live match can be bowled'}
          className="min-h-11 rounded-md bg-emerald-500 px-4 font-semibold text-slate-950 hover:bg-emerald-400 disabled:cursor-not-allowed disabled:bg-slate-700 disabled:text-slate-400 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
        >
          {bowl.kind === 'bowling' ? 'Bowling…' : 'Bowl next ball'}
        </button>
      </div>
    </li>
  )
}
