import { type ReactNode, useEffect, useEffectEvent, useState } from 'react'
import type { Match } from '../../api/types/match'
import { MATCHES_HASH, matchHash } from '../../app/navigation'
import type { AuthUser } from '../auth/auth.types'
import { RequireAuth } from '../auth/components/RequireAuth'
import { useAuth } from '../auth/useAuth'
import { type LoadMatches, useMatchList } from '../home/useMatchList'
import { defaultPredictionsApi, type PredictionsApi } from '../predictions/predictions.api'
import type { Prediction } from '../predictions/predictions.types'
import { type CallOutcome, type MatchRecord, matchDay, matchRecord, rangeLabel, rankText, type RecentCall, recentCalls, totals } from './predictionRecord'

export interface ProfilePageProps {
  /** Injectable for tests; defaults to `GET /api/matches`. */
  loadMatches?: LoadMatches
  /** Injectable for tests; defaults to the real predictions API. */
  api?: PredictionsApi
  /** For tests: the clock the match dates are relative to. */
  now?: Date
}

const ROLE_LABEL: Record<AuthUser['role'], string> = { FAN: 'Fan', ADMIN: 'Admin' }

const wrap = 'mx-auto w-full max-w-[1440px] px-[clamp(16px,2.5vw,32px)]'
const condensed = 'font-display font-bold'
const sectionTitle = `${condensed} text-section-sm leading-[1.05]`

/** "December 2026" */
function memberSince(iso: string): string {
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? iso : new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric' }).format(date)
}

/** `#/profile` (claudedesigns/Profile-html): the signed-in user's points, record and account. */
export function ProfilePage(props: ProfilePageProps) {
  const { state } = useAuth()
  if (state.status === 'authenticated') return <Profile key={state.user.id} user={state.user} {...props} />
  return (
    <div className="bg-kb-paper font-body text-body leading-normal text-kb-ink">
      <Hero>
        <h2 className={`${condensed} text-profile-name leading-[0.92] font-extrabold tracking-[-0.01em]`}>Profile</h2>
      </Hero>
      <div className={`${wrap} py-[clamp(40px,5vw,64px)]`}>
        <RequireAuth next="/profile" purpose="your profile" tone="light">
          {() => null}
        </RequireAuth>
      </div>
    </div>
  )
}

function Hero({ children }: { children: ReactNode }) {
  return (
    <section className="bg-kb-night pt-[calc(80px+clamp(28px,3.6vw,48px))] pb-[clamp(32px,4vw,52px)] text-white max-sm:pt-[100px] max-sm:pb-8">
      <div className={`${wrap} flex flex-wrap items-center gap-x-[clamp(24px,3.4vw,44px)] gap-y-6 max-sm:gap-x-[18px] max-sm:gap-y-5`}>{children}</div>
    </section>
  )
}

interface MatchData {
  match: Match
  predictions: Prediction[]
  record: MatchRecord
}

type RecordState = { kind: 'loading' } | { kind: 'error' } | { kind: 'ready'; data: MatchData[]; failed: number }

function useRecord(loadMatches: LoadMatches | undefined, api: PredictionsApi, userId: string) {
  const { state: list, retry } = useMatchList(loadMatches, 0)
  const [record, setRecord] = useState<RecordState>({ kind: 'loading' })
  const readMine = useEffectEvent((match: Match, signal: AbortSignal) => api.mine(match.id, { signal }))
  // A rank is a nice-to-have: a leaderboard that fails to load just leaves it out.
  const readBoard = useEffectEvent((match: Match, signal: AbortSignal) => api.leaderboard(match.id, { signal }).catch(() => null))
  const matches = list.kind === 'ready' ? list.matches : null

  useEffect(() => {
    if (matches === null) return
    const controller = new AbortController()
    // An upcoming match takes no predictions yet.
    const started = matches.filter((m) => m.status !== 'UPCOMING')
    Promise.allSettled(started.map(async (m) => ({ mine: await readMine(m, controller.signal), board: await readBoard(m, controller.signal) }))).then((results) => {
      if (controller.signal.aborted) return
      const data: MatchData[] = []
      let failed = 0
      results.forEach((result, i) => {
        if (result.status === 'rejected') failed++
        else if (result.value.mine.predictions.length > 0) {
          const match = started[i]!
          const predictions = result.value.mine.predictions
          data.push({ match, predictions, record: matchRecord(match, predictions, rankText(result.value.board, userId)) })
        }
      })
      setRecord(failed > 0 && failed === started.length ? { kind: 'error' } : { kind: 'ready', data, failed })
    })
    return () => controller.abort()
  }, [matches, userId])

  const state: RecordState = list.kind === 'error' ? { kind: 'error' } : record
  const again = () => {
    setRecord({ kind: 'loading' })
    retry()
  }
  return { state, retry: again }
}

function Profile({ user, loadMatches, api = defaultPredictionsApi, now }: ProfilePageProps & { user: AuthUser }) {
  const { state, retry } = useRecord(loadMatches, api, user.id)
  const data = state.kind === 'ready' ? state.data : []
  const records = data.map((d) => d.record)
  const sum = totals(records)
  const role = ROLE_LABEL[user.role]

  return (
    <div className="bg-kb-paper font-body text-body leading-normal text-kb-ink">
      <Hero>
        <span
          aria-hidden="true"
          className={`${condensed} inline-flex size-[clamp(88px,10vw,128px)] flex-none items-center justify-center rounded-full bg-kb-yellow text-avatar leading-none font-extrabold text-kb-ink`}
        >
          {user.name.charAt(0).toUpperCase()}
        </span>
        <div className="min-w-0 flex-[1_1_280px] max-sm:flex-1 max-sm:basis-0">
          <h2 className={`${condensed} text-profile-name leading-[0.92] font-extrabold tracking-[-0.01em] break-words`}>{user.name}</h2>
          <p className="mt-2.5 flex flex-wrap items-center gap-x-3.5 gap-y-1.5 text-body text-kb-mute2 max-sm:mt-2 max-sm:gap-x-2.5 max-sm:text-secondary">
            <span className={`inline-flex h-7 items-center rounded px-2.5 text-label font-bold text-kb-ink ${user.role === 'ADMIN' ? 'bg-white' : 'bg-kb-online'}`}>{role}</span>
            Member since {memberSince(user.createdAt)}
          </p>
        </div>
        {records.length > 0 && (
          <div className="flex-none text-right max-sm:flex max-sm:basis-full max-sm:items-baseline max-sm:gap-2.5 max-sm:border-t max-sm:border-white/15 max-sm:pt-[18px] max-sm:text-left">
            <div className={`${condensed} text-total leading-[0.82] font-extrabold text-kb-yellow max-sm:leading-[0.9]`}>{sum.points}</div>
            <div className="mt-2 text-body font-semibold max-sm:mt-0 max-sm:font-bold">points in all</div>
          </div>
        )}
      </Hero>

      <div className={`${wrap} flex flex-col gap-[clamp(40px,4.6vw,60px)] pt-[clamp(28px,3.6vw,44px)] pb-[clamp(48px,5.4vw,72px)] max-sm:gap-9 max-sm:pt-6 max-sm:pb-14`}>
        {state.kind === 'ready' && records.length > 0 && (
          <>
            <dl aria-label="Your totals" className="grid grid-cols-[repeat(auto-fit,minmax(min(150px,100%),1fr))] gap-3 max-sm:-mb-4 max-sm:gap-2.5">
              <Total value={String(sum.predictions)} label="calls made" />
              <Total value={String(sum.correct)} label="right range, 10 points each" />
              <Total value={String(sum.neighbour)} label="next to it, 3 points each" />
              <Total value={sum.accuracy === null ? '–' : `${sum.accuracy}%`} label="of finished calls right" highlight />
            </dl>
            <ThisMatch data={data} />
            <RecordByMatch records={records} now={now} failed={state.failed} />
          </>
        )}

        <div className="flex flex-wrap items-start gap-x-[clamp(32px,4.4vw,56px)] gap-y-10 max-sm:gap-y-9">
          <div className="min-w-0 flex-[1.6_1_340px]">
            {state.kind === 'loading' && <p className="text-kb-sub">Loading your record…</p>}
            {state.kind === 'error' && (
              <div role="alert" className="flex flex-wrap items-center gap-3 text-kb-red-text">
                <span>Your predictions could not be loaded.</span>
                <button type="button" onClick={retry} className="min-h-11 rounded-md border-2 border-kb-green px-4 font-semibold text-kb-green hover:bg-kb-hover">
                  Try again
                </button>
              </div>
            )}
            {state.kind === 'ready' &&
              (records.length === 0 ? (
                <div className="flex max-w-[560px] flex-col items-start gap-4">
                  <h3 className={sectionTitle}>No calls yet</h3>
                  <p className="text-intro leading-[1.45] text-kb-sub">Pick a range before an over starts. Your points and record will show up here.</p>
                  <a href={MATCHES_HASH} className="inline-flex min-h-[52px] items-center rounded-md bg-kb-yellow px-6 text-body font-bold text-kb-ink hover:bg-kb-yellow-hover">
                    Make your first call
                  </a>
                </div>
              ) : (
                <RecentCalls calls={recentCalls(data.map((d) => ({ teams: d.record.teams, predictions: d.predictions })))} />
              ))}
          </div>
          <Account user={user} role={role} />
        </div>
      </div>
    </div>
  )
}

function Total({ value, label, highlight = false }: { value: string; label: string; highlight?: boolean }) {
  return (
    <div className={`flex flex-col-reverse rounded-[10px] px-5 py-[18px] text-kb-ink max-sm:p-4 ${highlight ? 'bg-kb-yellow' : 'bg-white'}`}>
      <dt className={`mt-1.5 text-base leading-[1.3] max-sm:text-secondary max-sm:leading-[1.35] ${highlight ? 'text-kb-sub' : 'text-kb-sub2'}`}>{label}</dt>
      <dd className={`${condensed} text-stat-tile leading-none font-extrabold`}>{value}</dd>
    </div>
  )
}

/** The live match the user has calls in: their latest call and place on its leaderboard. */
function ThisMatch({ data }: { data: MatchData[] }) {
  const live = data.find((d) => d.match.status === 'LIVE')
  if (!live) return null
  const latest = live.predictions[0]!
  const pending = latest.status === 'PENDING'
  return (
    <section
      aria-label="This match"
      className="flex flex-wrap items-center gap-x-7 gap-y-[18px] rounded-[10px] bg-[repeating-linear-gradient(90deg,var(--color-kb-field)_0_80px,var(--color-kb-field2)_80px_160px)] p-[clamp(20px,2.6vw,32px)] text-white max-sm:justify-between max-sm:gap-x-6 max-sm:rounded-xl max-sm:bg-[repeating-linear-gradient(90deg,var(--color-kb-field)_0_64px,var(--color-kb-field2)_64px_128px)] max-sm:px-[18px] max-sm:py-[22px]"
    >
      <div className="min-w-0 flex-[1_1_280px]">
        <div className="flex flex-wrap items-center gap-x-3.5 gap-y-2 text-base">
          <span className="inline-flex h-[26px] items-center rounded bg-kb-red px-[9px] text-label font-bold">Live</span>
          <span className="font-semibold">{live.record.teams}</span>
        </div>
        <h3 className={`${condensed} mt-2.5 text-context leading-[1.05]`}>
          You called {rangeLabel(latest.bucket)} for over {latest.over + 1}
        </h3>
        <p className="mt-1 text-body text-[#ddede3]">
          {pending ? 'It settles when the over ends.' : latest.status === 'VOID' ? 'That over wasn’t finished.' : `It went for ${latest.actualRuns ?? 0}, +${latest.points} points.`}
          {live.record.rank && <> You&apos;re {live.record.rank} on this match&apos;s leaderboard.</>}
        </p>
      </div>
      <a
        href={matchHash(live.match.id)}
        className="inline-flex min-h-[52px] items-center rounded-md bg-kb-yellow px-6 text-body font-bold whitespace-nowrap text-kb-ink hover:bg-kb-yellow-hover max-sm:min-h-[50px] max-sm:max-w-[260px] max-sm:flex-[1_1_180px] max-sm:justify-center"
      >
        Back to the match
      </a>
    </section>
  )
}

function RecordByMatch({ records, now, failed }: { records: MatchRecord[]; now?: Date; failed: number }) {
  const sum = totals(records)
  const head = 'border-b-2 border-kb-ink px-3 pb-2.5 text-label font-semibold whitespace-nowrap'
  const cell = 'border-b border-kb-rule px-3 py-3.5 text-body whitespace-nowrap'
  const num = `${cell} text-right ${condensed} text-2xl`
  const foot = `border-t-2 border-kb-ink px-3 py-3.5 text-right ${condensed} text-figure font-extrabold`
  return (
    <section aria-labelledby="profile-record">
      <h3 id="profile-record" className={sectionTitle}>
        Record by match
      </h3>
      <div className="mt-4 overflow-x-auto rounded-[10px] bg-white px-[clamp(8px,1.4vw,16px)] pt-4 pb-1 max-sm:hidden">
        <table className="w-full min-w-[680px] border-separate border-spacing-0">
          <thead>
            <tr>
              <th scope="col" className={`${head} w-[34%] text-left`}>
                Match
              </th>
              <th scope="col" className={`${head} w-[14%] text-left`}>
                Date
              </th>
              <th scope="col" className={`${head} w-[9%] text-right`}>
                Calls
              </th>
              <th scope="col" className={`${head} w-[9%] text-right`}>
                Right
              </th>
              <th scope="col" className={`${head} w-[10%] text-right`}>
                Next to it
              </th>
              <th scope="col" className={`${head} w-[10%] text-right`}>
                Points
              </th>
              <th scope="col" className={`${head} w-[14%] text-right`}>
                Rank
              </th>
            </tr>
          </thead>
          <tbody className="[&>tr:last-child>*]:border-b-0">
            {records.map((r) => (
              <tr key={r.matchId}>
                <th scope="row" className={`${cell} text-left font-semibold whitespace-normal`}>
                  <a href={matchHash(r.matchId)} className="text-kb-ink hover:text-kb-green hover:underline">
                    {r.teams}
                  </a>
                  <span className="block text-label font-normal text-kb-sub2">
                    {[r.format, r.status === 'LIVE' ? 'live' : null].filter(Boolean).join(', ') || r.matchName}
                  </span>
                </th>
                <td className={`${cell} text-kb-sub`}>{matchDay(r.startsAt, now)}</td>
                <td className={num}>{r.predictions}</td>
                <td className={num}>{r.correct}</td>
                <td className={num}>{r.neighbour}</td>
                <td className={num}>{r.points}</td>
                <td className={`${cell} text-right text-kb-sub`}>{r.rank ?? '–'}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row" className="border-t-2 border-kb-ink px-3 py-3.5 text-left text-body">
                Total
              </th>
              <td className="border-t-2 border-kb-ink" />
              <td className={foot}>{sum.predictions}</td>
              <td className={foot}>{sum.correct}</td>
              <td className={foot}>{sum.neighbour}</td>
              <td className={`${foot} text-kb-green`}>{sum.points}</td>
              <td className="border-t-2 border-kb-ink" />
            </tr>
          </tfoot>
        </table>
      </div>
      {/* Phones: one block per match with its figures in a row, then the total, instead of the wide table. */}
      <div className="mt-3.5 rounded-xl bg-white px-4 py-1.5 sm:hidden">
        {records.map((r) => (
          <article key={r.matchId} className="border-b-2 border-kb-ink py-3.5">
            <div className="flex items-baseline justify-between gap-3">
              <div className="min-w-0">
                <h4 className="text-[16px] font-bold">
                  <a href={matchHash(r.matchId)} className="text-kb-ink hover:text-kb-green hover:underline">
                    {r.teams}
                  </a>
                </h4>
                <p className="mt-0.5 text-label text-kb-sub2">
                  {[r.format, r.status === 'LIVE' ? 'live' : null].filter(Boolean).join(', ') || r.matchName} · {matchDay(r.startsAt, now)}
                </p>
              </div>
              <span className="flex-none text-secondary text-kb-sub">{r.rank ?? '–'}</span>
            </div>
            <Figures className="mt-3.5" calls={r.predictions} right={r.correct} next={r.neighbour} points={r.points} />
          </article>
        ))}
        <div className="py-3.5">
          <h4 className="text-[16px] font-bold">Total</h4>
          <Figures className="mt-2.5" calls={sum.predictions} right={sum.correct} next={sum.neighbour} points={sum.points} total />
        </div>
      </div>
      {failed > 0 && (
        <p role="status" className="mt-3 text-label text-kb-sub">
          {failed} {failed === 1 ? 'match' : 'matches'} could not be loaded and {failed === 1 ? 'is' : 'are'} not counted.
        </p>
      )}
    </section>
  )
}

const OUTCOME_PILL: Record<CallOutcome, string> = {
  Pending: 'bg-kb-rule2 text-kb-ink',
  'Next to it': 'bg-[#fff3c4] text-[#5c4600]',
  Right: 'bg-kb-green text-white',
  Missed: 'bg-kb-paper text-kb-sub',
  Void: 'bg-kb-paper text-kb-sub',
}

function Figures({ calls, right, next, points, total = false, className = '' }: { calls: number; right: number; next: number; points: number; total?: boolean; className?: string }) {
  const value = `${condensed} mt-0.5 leading-none ${total ? 'text-figure font-extrabold' : 'text-figure'}`
  return (
    <dl className={`grid grid-cols-4 gap-2 ${className}`}>
      {(
        [
          ['Calls', calls],
          ['Right', right],
          ['Next to it', next],
          ['Points', points],
        ] as const
      ).map(([label, n]) => (
        <div key={label}>
          <dt className="text-tag text-kb-sub2">{label}</dt>
          <dd className={`${value} ${total && label === 'Points' ? 'text-kb-green' : ''}`}>{n}</dd>
        </div>
      ))}
    </dl>
  )
}

function RecentCalls({ calls }: { calls: RecentCall[] }) {
  return (
    <section aria-labelledby="profile-calls">
      <h3 id="profile-calls" className={sectionTitle}>
        Recent calls
      </h3>
      <ul className="mt-3.5 list-none rounded-[10px] bg-white px-[clamp(16px,2vw,24px)] py-1 max-sm:rounded-xl max-sm:px-4">
        {calls.map((c, i) => (
          <li key={`${i}-${c.matchId}-${c.id}`} className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-kb-rule py-3.5 last:border-b-0 max-sm:flex-nowrap max-sm:gap-x-3 max-sm:py-4">
            <div className="min-w-0 flex-[1_1_220px] max-sm:flex-auto">
              <div className="text-body leading-[1.3] font-bold max-sm:text-secondary">
                Over {c.over} <span className="font-normal text-kb-sub2">{c.teams}</span>
              </div>
              <div className="text-base leading-[1.4] text-kb-sub max-sm:mt-1 max-sm:text-body">
                You called <strong className="text-kb-ink">{c.range}</strong>. {c.detail}
              </div>
            </div>
            <span className="ml-auto flex items-center gap-4 max-sm:flex-none max-sm:flex-col max-sm:items-end max-sm:gap-1.5">
              <span className={`inline-flex min-h-[30px] items-center rounded-full px-3 text-label font-bold whitespace-nowrap max-sm:min-h-6 max-sm:px-2.5 max-sm:text-tag ${OUTCOME_PILL[c.outcome]}`}>{c.outcome}</span>
              <span className={`${condensed} min-w-[52px] text-right text-figure leading-none font-extrabold max-sm:min-w-0`}>{c.pointsText}</span>
            </span>
          </li>
        ))}
      </ul>
      <p className="mt-3 text-label text-kb-sub2">A void call scores nothing and doesn&apos;t count against you.</p>
    </section>
  )
}

function Account({ user, role }: { user: AuthUser; role: string }) {
  const { logout } = useAuth()
  const rows: [string, string][] = [
    ['Name', user.name],
    ['Email', user.email],
    ['Role', role],
    ['Member since', memberSince(user.createdAt)],
  ]
  return (
    <section aria-labelledby="profile-account" className="min-w-0 flex-[1_1_280px]">
      <h3 id="profile-account" className={sectionTitle}>
        Account
      </h3>
      <div className="mt-3.5 rounded-[10px] bg-white px-[clamp(16px,2vw,24px)] pt-1 pb-[22px] max-sm:rounded-xl max-sm:px-4 max-sm:pt-1.5 max-sm:pb-[18px]">
        <dl>
          {rows.map(([label, value]) => (
            <div key={label} className="flex flex-wrap justify-between gap-x-4 gap-y-0.5 border-b border-kb-rule py-3.5 max-sm:flex-nowrap max-sm:gap-x-3">
              <dt className="text-base text-kb-sub2">{label}</dt>
              <dd className="min-w-0 text-body font-semibold [overflow-wrap:anywhere] max-sm:text-right">{value}</dd>
            </div>
          ))}
        </dl>
        <button
          type="button"
          onClick={logout}
          className="mt-5 min-h-12 w-full max-sm:mt-[18px] max-sm:min-h-[50px] cursor-pointer rounded-md border-2 border-kb-green bg-white text-body font-bold text-kb-green hover:bg-[#eaf1ec]"
        >
          Log out
        </button>
      </div>
    </section>
  )
}
