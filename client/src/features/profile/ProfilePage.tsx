import { useEffect, useEffectEvent, useState } from 'react'
import type { Match } from '../../api/types/match'
import { MATCHES_HASH, matchHash } from '../../app/navigation'
import type { AuthUser } from '../auth/auth.types'
import { RequireAuth } from '../auth/components/RequireAuth'
import { useAuth } from '../auth/useAuth'
import { type LoadMatches, useMatchList } from '../home/useMatchList'
import { defaultPredictionsApi, type PredictionsApi } from '../predictions/predictions.api'
import { type MatchRecord, matchRecord, totals } from './predictionRecord'

export interface ProfilePageProps {
  /** Injectable for tests; defaults to `GET /api/matches`. */
  loadMatches?: LoadMatches
  /** Injectable for tests; defaults to the real predictions API. */
  api?: PredictionsApi
}

const ROLE_LABEL: Record<AuthUser['role'], string> = { FAN: 'Fan', ADMIN: 'Admin' }

function memberSince(iso: string): string {
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? iso : new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }).format(date)
}

/** `#/profile`: the signed-in user's account and prediction record. */
export function ProfilePage(props: ProfilePageProps) {
  return (
    <div className="flex flex-col gap-6">
      <h2 className="text-3xl font-bold tracking-tight text-white">Profile</h2>
      <RequireAuth next="/profile" purpose="your profile">
        {(user) => <Profile key={user.id} user={user} {...props} />}
      </RequireAuth>
    </div>
  )
}

function Profile({ user, loadMatches, api = defaultPredictionsApi }: ProfilePageProps & { user: AuthUser }) {
  const { logout } = useAuth()
  return (
    <>
      <section aria-labelledby="profile-account" className="flex flex-col gap-4 rounded-xl border border-slate-800 bg-slate-900 p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 id="profile-account" className="text-xl font-semibold text-white">
            {user.name}
          </h3>
          <button type="button" onClick={logout} className="rounded-full border border-slate-700 px-4 py-2 text-sm font-medium text-slate-100 hover:bg-slate-800">
            Log out
          </button>
        </div>
        <dl className="grid gap-x-8 gap-y-3 text-sm sm:grid-cols-3">
          <div>
            <dt className="text-slate-400">Email</dt>
            <dd className="mt-0.5 break-all text-slate-100">{user.email}</dd>
          </div>
          <div>
            <dt className="text-slate-400">Account</dt>
            <dd className="mt-0.5 text-slate-100">{ROLE_LABEL[user.role]}</dd>
          </div>
          <div>
            <dt className="text-slate-400">Member since</dt>
            <dd className="mt-0.5 text-slate-100">{memberSince(user.createdAt)}</dd>
          </div>
        </dl>
      </section>

      <PredictionRecord loadMatches={loadMatches} api={api} />
    </>
  )
}

type RecordState = { kind: 'loading' } | { kind: 'error' } | { kind: 'ready'; records: MatchRecord[]; failed: number }

/** The user's predictions per match: GET .../predictions/me for each match that has started. */
function PredictionRecord({ loadMatches, api }: { loadMatches?: LoadMatches; api: PredictionsApi }) {
  const { state: list, retry } = useMatchList(loadMatches, 0)
  const [record, setRecord] = useState<RecordState>({ kind: 'loading' })
  const readMine = useEffectEvent((match: Match, signal: AbortSignal) => api.mine(match.id, { signal }))
  const matches = list.kind === 'ready' ? list.matches : null

  useEffect(() => {
    if (matches === null) return
    const controller = new AbortController()
    // An upcoming match takes no predictions yet.
    const started = matches.filter((m) => m.status !== 'UPCOMING')
    Promise.allSettled(started.map((m) => readMine(m, controller.signal))).then((results) => {
      if (controller.signal.aborted) return
      const records: MatchRecord[] = []
      let failed = 0
      results.forEach((result, i) => {
        if (result.status === 'rejected') failed++
        else if (result.value.predictions.length > 0) records.push(matchRecord(started[i]!, result.value.predictions))
      })
      setRecord(failed > 0 && failed === started.length ? { kind: 'error' } : { kind: 'ready', records, failed })
    })
    return () => controller.abort()
  }, [matches])

  const failedToLoad = list.kind === 'error' || record.kind === 'error'

  return (
    <section aria-labelledby="profile-record" className="flex flex-col gap-4 rounded-xl border border-slate-800 bg-slate-900 p-6">
      <div className="flex flex-col gap-1">
        <h3 id="profile-record" className="text-xl font-semibold text-white">
          Your predictions
        </h3>
        <p className="text-sm text-slate-400">Your most recent predictions in each match (up to 50 per match).</p>
      </div>

      {failedToLoad ? (
        <div role="alert" className="flex flex-wrap items-center gap-3 text-rose-300">
          <span>Your predictions could not be loaded.</span>
          <button
            type="button"
            onClick={() => {
              setRecord({ kind: 'loading' })
              retry()
            }}
            className="rounded-md border border-rose-700 px-3 py-1 font-medium hover:bg-rose-950"
          >
            Try again
          </button>
        </div>
      ) : record.kind === 'loading' ? (
        <p className="text-slate-400">Loading your predictions…</p>
      ) : record.records.length === 0 ? (
        <p className="text-slate-300">
          You haven&apos;t made any predictions yet.{' '}
          <a href={MATCHES_HASH} className="font-medium text-emerald-400 underline underline-offset-4 hover:text-emerald-300">
            Call the next over in the Match Centre
          </a>
          .
        </p>
      ) : (
        <RecordTable records={record.records} failed={record.failed} />
      )}
    </section>
  )
}

function RecordTable({ records, failed }: { records: MatchRecord[]; failed: number }) {
  const sum = totals(records)
  const num = 'px-3 py-2 text-right tabular-nums'
  return (
    <>
      <p className="text-lg text-slate-100">
        <span className="font-semibold">{sum.points} points</span> from {sum.predictions} {sum.predictions === 1 ? 'prediction' : 'predictions'}, {sum.correct}{' '}
        called exactly.
      </p>
      <div className="overflow-x-auto">
        <table className="w-full text-sm text-slate-200">
          <thead className="text-slate-400">
            <tr className="border-b border-slate-800">
              <th scope="col" className="py-2 pr-3 text-left font-medium">
                Match
              </th>
              <th scope="col" className={`${num} font-medium`}>
                Predictions
              </th>
              <th scope="col" className={`${num} font-medium`}>
                Exact
              </th>
              <th scope="col" className={`${num} font-medium`}>
                Pending
              </th>
              <th scope="col" className={`${num} font-medium`}>
                Points
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800">
            {records.map((r) => (
              <tr key={r.matchId}>
                <th scope="row" className="py-2 pr-3 text-left font-medium">
                  <a href={matchHash(r.matchId)} className="hover:text-emerald-300 hover:underline">
                    {r.matchName}
                  </a>
                </th>
                <td className={num}>{r.predictions}</td>
                <td className={num}>{r.correct}</td>
                <td className={num}>{r.pending}</td>
                <td className={`${num} font-semibold`}>{r.points}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {failed > 0 && (
        <p role="status" className="text-sm text-amber-300">
          {failed} {failed === 1 ? 'match' : 'matches'} could not be loaded and {failed === 1 ? 'is' : 'are'} not counted.
        </p>
      )}
    </>
  )
}
