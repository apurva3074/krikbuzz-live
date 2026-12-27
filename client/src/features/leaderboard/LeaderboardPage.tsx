import { type ReactNode, useEffect, useEffectEvent, useId, useState } from 'react'
import type { Match } from '../../api/types/match'
import { HOME_HASH, loginHash, matchHash, signupHash } from '../../app/navigation'
import { formatOvers } from '../../lib/format'
import { useAuth } from '../auth/useAuth'
import { type LoadMatches, useMatchList } from '../home/useMatchList'
import { defaultPredictionsApi, type PredictionsApi } from '../predictions/predictions.api'
import type { Leaderboard, LeaderboardEntry } from '../predictions/predictions.types'
import { defaultLeaderboardMatch } from './defaultMatch'
import { allTimeEntries, yourPlace } from './leaderboardView'

export interface LeaderboardPageProps {
  /** Injectable for tests; defaults to `GET /api/matches`. */
  loadMatches?: LoadMatches
  /** Injectable for tests; defaults to the real predictions API. */
  api?: PredictionsApi
  /** How often a live match's leaderboard is re-read; 0 turns it off. */
  refreshMs?: number
}

type View = 'This match' | 'All time'
type BoardState = { kind: 'loading' } | { kind: 'error' } | { kind: 'ready'; entries: LeaderboardEntry[] }

const wrap = 'mx-auto w-full max-w-[1440px] px-[clamp(16px,2.5vw,32px)]'
const condensed = 'font-display font-bold'
const darkCard = 'm-[5px] flex min-w-0 flex-col justify-center gap-2.5 rounded-[10px] bg-kb-night px-[clamp(18px,2.4vw,28px)] py-[22px] text-white shadow-[0_0_0_5px_#fff] max-sm:m-0 max-sm:rounded-[14px] max-sm:border-[3px] max-sm:border-white max-sm:px-[18px] max-sm:py-5 max-sm:shadow-none'

const teamsOf = (m: Match) => m.teams.map((t) => t.name).join(' v ') || m.name

/** `#/leaderboard` (claudedesigns/Leaderboard, logged out-html): one match's table, or every match's points summed. */
export function LeaderboardPage({ loadMatches, api = defaultPredictionsApi, refreshMs = 30_000 }: LeaderboardPageProps) {
  const { state, retry } = useMatchList(loadMatches, 0)
  const { state: auth } = useAuth()
  const [view, setView] = useState<View>('This match')
  const [chosenId, setChosenId] = useState<string | null>(null)
  const selectId = useId()

  const matches = state.kind === 'ready' ? state.matches : []
  const selected = matches.find((m) => m.id === chosenId) ?? defaultLeaderboardMatch(matches)
  const started = matches.filter((m) => m.status !== 'UPCOMING')
  const live = matches.find((m) => m.status === 'LIVE') ?? null
  const userId = auth.status === 'authenticated' ? auth.user.id : null

  const matchBoard = useMatchBoard(view === 'This match' ? (selected?.id ?? null) : null, api, selected?.status === 'LIVE' ? refreshMs : 0)
  const allBoard = useAllTimeBoard(view === 'All time' ? started : null, api)
  const board = view === 'This match' ? matchBoard : allBoard
  const entries = board.kind === 'ready' ? board.entries : []

  return (
    <div className="bg-kb-paper font-body text-body leading-normal text-kb-ink">
      <section className="bg-[repeating-linear-gradient(90deg,var(--color-kb-field)_0_80px,var(--color-kb-field2)_80px_160px)] pt-[calc(80px+clamp(28px,3.4vw,44px))] pb-[clamp(36px,4vw,52px)] text-white max-sm:bg-[repeating-linear-gradient(90deg,var(--color-kb-field)_0_64px,var(--color-kb-field2)_64px_128px)] max-sm:pt-[100px] max-sm:pb-9">
        <div className={`${wrap} flex flex-col gap-6 max-sm:gap-6`}>
          <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-[18px] max-sm:gap-y-5">
            <div className="min-w-0 flex-[1_1_320px]">
              <h2 className={`${condensed} text-page-title leading-[0.92] font-extrabold`}>Leaderboard</h2>
              <p className="mt-3 max-w-[46ch] text-lg text-[#ddede3] max-sm:mt-2.5 max-sm:text-[17px] max-sm:leading-normal max-sm:text-[#e8f4ec]">Points for calling each over: 10 for the right range, 3 for the one next to it.</p>
            </div>
            <div role="group" aria-label="Show points for" className="inline-flex rounded-lg bg-kb-night p-1 max-sm:flex max-sm:w-full max-sm:max-w-[280px] max-sm:rounded-[10px]">
              {(['This match', 'All time'] as const).map((v) => (
                <button
                  key={v}
                  type="button"
                  aria-pressed={view === v}
                  onClick={() => setView(v)}
                  className={`min-h-11 cursor-pointer rounded-md px-5 text-body font-bold max-sm:flex-1 max-sm:rounded-[7px] max-sm:px-2 ${view === v ? 'bg-white text-kb-ink' : 'bg-transparent text-white hover:bg-white/15'}`}
                >
                  {v}
                </button>
              ))}
            </div>
          </div>

          {state.kind === 'loading' && <p className="text-lg">Loading matches…</p>}
          {state.kind === 'error' && (
            <div role="alert" className="flex flex-wrap items-center gap-3 text-lg">
              <span>The matches could not be loaded.</span>
              <button type="button" onClick={retry} className="min-h-11 rounded-md border-2 border-white px-4 font-semibold hover:bg-white/10">
                Try again
              </button>
            </div>
          )}
          {state.kind === 'ready' && selected === null && <p className="text-lg">No matches are available.</p>}

          {selected !== null && (
            <div className="flex flex-wrap gap-6 max-sm:gap-4">
              <section aria-label="Which points these are" className={`flex-[1.5_1_320px] ${darkCard}`}>
                {view === 'This match' ? (
                  <MatchSummary match={selected} matches={matches} selectId={selectId} onChoose={setChosenId} refreshes={selected.status === 'LIVE' && refreshMs > 0} />
                ) : (
                  <>
                    <p className="text-base font-semibold text-kb-mute2">Every match so far</p>
                    <p className={`${condensed} text-context leading-[1.05]`}>
                      {board.kind === 'ready'
                        ? `${entries.length} ${entries.length === 1 ? 'fan' : 'fans'} across ${started.length} ${started.length === 1 ? 'match' : 'matches'}`
                        : 'Adding up every match…'}
                    </p>
                    <p className="text-base text-kb-mute">Void overs don&rsquo;t count. Totals update when each over is settled.</p>
                  </>
                )}
              </section>
              <YourPlaceCard entries={entries} ready={board.kind === 'ready'} userId={userId} anonymous={auth.status === 'anonymous'} />
            </div>
          )}
        </div>
      </section>

      {selected !== null && (
        <div className={`${wrap} flex flex-wrap items-start gap-6 pt-[clamp(32px,4vw,52px)] pb-[clamp(44px,5vw,64px)] max-sm:gap-4 max-sm:pt-7 max-sm:pb-14`}>
          <section aria-labelledby="board-title" className="min-w-0 flex-[2_1_480px] rounded-[10px] bg-white px-[clamp(16px,2.2vw,26px)] py-[22px] max-sm:rounded-xl max-sm:px-[18px] max-sm:py-5">
            <div className="mb-3.5 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
              <h3 id="board-title" className={`${condensed} min-w-0 text-panel-title leading-[1.05] break-words`}>
                {view === 'This match' ? teamsOf(selected) : 'All time'}
              </h3>
              <span className="text-label text-kb-sub2">
                {view === 'All time' ? 'Points from every match' : board.kind === 'ready' ? `${entries.length} ${entries.length === 1 ? 'fan has' : 'fans have'} points on the table` : ''}
              </span>
            </div>
            <BoardTable state={board} userId={userId} />
          </section>

          <div className="flex min-w-0 flex-[1_1_280px] flex-col gap-6 max-sm:gap-4">
            <HowPointsWork />
            <NextCall live={live} />
          </div>
        </div>
      )}
    </div>
  )
}

function MatchSummary({ match, matches, selectId, onChoose, refreshes }: { match: Match; matches: Match[]; selectId: string; onChoose: (id: string) => void; refreshes: boolean }) {
  const batting = match.teams.find((t) => t.id === match.battingTeamId)
  const scored = match.lastSeq !== null && match.lastSeq > 0
  const label = match.status === 'LIVE' ? 'Live' : match.status === 'UPCOMING' ? 'Upcoming' : 'Result'
  let headline: string
  if (scored && batting) headline = `${batting.name} ${match.runs}/${match.wickets} after ${formatOvers(match.legalBalls)} overs`
  else if (match.status === 'COMPLETED') headline = match.latestResult?.summary ?? 'Match finished'
  else headline = match.status === 'UPCOMING' ? 'Not started yet' : 'About to start'

  return (
    <>
      <div className="flex flex-wrap items-center gap-x-3.5 gap-y-2 text-base">
        <span className={`inline-flex h-[26px] items-center rounded px-[9px] text-label font-bold ${match.status === 'LIVE' ? 'bg-kb-red' : 'bg-kb-line'}`}>{label}</span>
        <span className="font-semibold">{teamsOf(match)}</span>
        {refreshes && (
          <span className="inline-flex items-center gap-2 text-label text-kb-mute2">
            <span aria-hidden="true" className="size-[9px] rounded-full bg-kb-online" />
            Updates every 30 seconds
          </span>
        )}
      </div>
      <p className={`${condensed} text-context leading-[1.05]`}>{headline}</p>
      <p className="text-base text-kb-mute">
        {match.status === 'LIVE' ? 'Calls on the over being bowled score when it ends.' : 'Points from the calls made on this match.'}
      </p>
      <div className="mt-1 flex flex-wrap items-center gap-3 max-sm:mt-2 max-sm:flex-col max-sm:items-stretch max-sm:gap-1.5">
        <label htmlFor={selectId} className="text-label font-semibold text-kb-mute2 max-sm:font-bold max-sm:text-white">
          Match
        </label>
        <select
          id={selectId}
          value={match.id}
          onChange={(event) => onChoose(event.target.value)}
          className="min-h-11 min-w-0 rounded-md border-2 border-kb-line2 bg-kb-night2 px-3 text-white focus-visible:border-kb-yellow focus-visible:outline-none max-sm:min-h-12 max-sm:w-full max-sm:border-[1.5px]"
        >
          {matches.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name} ({m.status === 'LIVE' ? 'Live' : m.status === 'UPCOMING' ? 'Upcoming' : 'Completed'})
            </option>
          ))}
        </select>
        <a href={matchHash(match.id)} className="text-label font-bold text-white underline underline-offset-4 hover:text-kb-yellow max-sm:mt-2 max-sm:inline-flex max-sm:min-h-11 max-sm:items-center max-sm:self-start max-sm:text-body">
          {match.status === 'LIVE' ? 'Predict the next over' : 'Open in the Match Centre'}
        </a>
      </div>
    </>
  )
}

function YourPlaceCard({ entries, ready, userId, anonymous }: { entries: LeaderboardEntry[]; ready: boolean; userId: string | null; anonymous: boolean }) {
  const place = userId === null ? null : yourPlace(entries, userId)
  let body: ReactNode
  if (anonymous) {
    body = (
      <>
        <p className={`${condensed} text-context leading-[1.05]`}>Where would you rank?</p>
        <p className="text-base text-kb-sub">Log in to see your place and start calling overs.</p>
        <div className="mt-2 flex flex-wrap items-center gap-x-3.5 gap-y-2.5">
          <a href={loginHash('/leaderboard')} className="inline-flex min-h-[46px] items-center rounded-md bg-kb-ink px-[18px] text-base font-bold text-white hover:bg-kb-line">
            Log in
          </a>
          <span className="text-base">
            or{' '}
            <a href={signupHash('/leaderboard')} className="font-bold text-kb-ink underline underline-offset-4">
              sign up
            </a>
          </span>
        </div>
      </>
    )
  } else if (userId === null || !ready) {
    body = <p className="text-base text-kb-sub">{userId === null ? 'Checking your sign-in…' : 'Finding your place…'}</p>
  } else if (place === null) {
    body = (
      <>
        <p className="text-base font-semibold">Your place</p>
        <p className={`${condensed} text-context leading-[1.05]`}>Not on the table yet</p>
        <p className="text-base text-kb-sub">Your points show up once an over you called is settled.</p>
      </>
    )
  } else {
    body = (
      <>
        <p className="text-base font-semibold">Your place</p>
        <p className="flex items-baseline gap-3.5">
          <span className={`${condensed} text-rank leading-[0.9] font-extrabold`}>{place.rank}</span>
          <span className={`${condensed} text-figure leading-none`}>{place.points} pts</span>
        </p>
        <p className="text-base text-kb-sub">{place.gap}</p>
      </>
    )
  }
  return (
    <section aria-label="Your place" className="m-[5px] flex min-w-0 flex-[1_1_280px] flex-col justify-center gap-1.5 rounded-[10px] bg-kb-yellow px-[clamp(18px,2.4vw,28px)] py-[22px] text-kb-ink max-sm:m-0 max-sm:rounded-[14px] max-sm:px-5 max-sm:py-6">
      {body}
    </section>
  )
}

function BoardTable({ state, userId }: { state: BoardState; userId: string | null }) {
  if (state.kind === 'loading') return <p className="text-kb-sub">Loading the leaderboard…</p>
  if (state.kind === 'error')
    return (
      <p role="alert" className="text-kb-red-text">
        The leaderboard could not be loaded.
      </p>
    )
  if (state.entries.length === 0) return <p className="text-kb-sub">No points yet. Make a call to be the first on the table!</p>

  const head = 'border-b-2 border-kb-ink px-3 pb-2.5 text-label font-semibold whitespace-nowrap max-sm:px-1.5 max-sm:font-bold'
  return (
    <table aria-label="Leaderboard" className="w-full border-separate border-spacing-0">
      <thead>
        <tr>
          <th scope="col" className={`${head} w-14 text-left`}>
            Rank
          </th>
          <th scope="col" className={`${head} text-left`}>
            Fan
          </th>
          <th scope="col" className={`${head} text-right`}>
            Points
          </th>
        </tr>
      </thead>
      <tbody className="[&>tr:last-child>*]:border-b-0">
        {state.entries.map((e) => {
          const me = e.userId === userId
          const cell = `border-b border-kb-rule p-3 max-sm:px-1.5 ${me ? 'bg-[#fff3c4]' : ''}`
          return (
            <tr key={e.userId} aria-current={me ? 'true' : undefined}>
              <td className={cell}>
                <span
                  className={`${condensed} inline-flex size-9 max-sm:size-[38px] items-center justify-center rounded-full text-chip leading-none font-extrabold text-kb-ink ${e.rank === 1 ? 'bg-kb-yellow' : me ? 'bg-white' : 'bg-[#eef2ef]'}`}
                >
                  {e.rank}
                </span>
              </td>
              <th scope="row" className={`${cell} text-left text-body font-semibold`}>
                <span className="inline-flex flex-wrap items-center gap-x-2.5 gap-y-1">
                  {e.name}
                  {me && <span className="inline-flex h-6 items-center rounded-full bg-kb-ink px-2 text-sm font-bold text-white">You</span>}
                </span>
              </th>
              <td className={`${cell} text-right ${condensed} text-figure leading-none font-extrabold`}>{e.points}</td>
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}

const POINTS = [
  { value: '10', label: 'Right range', chip: 'border-kb-yellow bg-kb-yellow' },
  { value: '3', label: 'The range next to it', chip: 'border-[#b98900] bg-[#fff3c4]' },
  { value: '0', label: 'Two ranges away', chip: 'border-[#a9b8af] bg-white' },
] as const

function HowPointsWork() {
  return (
    <section aria-labelledby="how-points-title" className="rounded-[10px] bg-white px-[clamp(18px,2.2vw,26px)] py-[22px] max-sm:rounded-xl max-sm:px-[18px] max-sm:py-5">
      <h3 id="how-points-title" className={`${condensed} text-stat leading-[1.05]`}>
        How points work
      </h3>
      <p className="mt-1.5 text-base text-kb-sub">Before each over, pick how many runs it will go for. Extras count.</p>
      <ul className="mt-2 list-none p-0">
        {POINTS.map((p) => (
          <li key={p.value} className="flex items-center gap-3.5 border-b border-kb-rule py-3 max-sm:gap-4">
            <span className={`${condensed} inline-flex h-10 min-w-14 max-sm:h-11 max-sm:min-w-[62px] flex-none items-center justify-center rounded-full border-2 px-2.5 text-2xl leading-none font-extrabold text-kb-ink ${p.chip}`}>
              {p.value}
            </span>
            <span className="text-base leading-[1.4]">{p.label}</span>
          </li>
        ))}
      </ul>
      <p className="mt-3 text-label text-kb-sub2">Ranges are 0–5, 6–10 and 11+. If an over is abandoned, calls on it are void and score nothing.</p>
    </section>
  )
}

function NextCall({ live }: { live: Match | null }) {
  return (
    <section aria-labelledby="next-call-title" className="flex flex-col items-start gap-3 rounded-[10px] bg-kb-green px-[clamp(18px,2.2vw,26px)] py-[22px] text-white max-sm:items-stretch max-sm:rounded-xl max-sm:px-[18px]">
      <h3 id="next-call-title" className={`${condensed} text-stat leading-[1.05]`}>
        {live ? 'Calls are open' : 'No match is live'}
      </h3>
      <p className="text-base text-[#ddede3]">
        {live ? `Call the next over of ${teamsOf(live)} before its first ball is bowled.` : 'See what’s coming up and call the first over when it starts.'}
      </p>
      <a
        href={live ? matchHash(live.id) : HOME_HASH}
        className="inline-flex min-h-12 items-center rounded-md bg-kb-yellow px-5 text-body font-bold text-kb-ink hover:bg-kb-yellow-hover max-sm:mt-1.5 max-sm:min-h-[50px] max-sm:justify-center"
      >
        {live ? 'Go to the match' : 'See upcoming matches'}
      </a>
    </section>
  )
}

/** One match's leaderboard, re-read every `refreshMs`; a response never replaces a newer one (asOfSeq). Null: not shown. */
function useMatchBoard(matchId: string | null, api: PredictionsApi, refreshMs: number): BoardState {
  const [state, setState] = useState<{ matchId: string | null; board: Leaderboard | null; error: boolean }>({ matchId, board: null, error: false })
  const [request, setRequest] = useState(0)
  const load = useEffectEvent((id: string, signal: AbortSignal) => api.leaderboard(id, { signal }))
  // A different match starts from loading.
  if (state.matchId !== matchId) setState({ matchId, board: null, error: false })

  useEffect(() => {
    if (matchId === null) return
    const controller = new AbortController()
    load(matchId, controller.signal).then(
      (next) => {
        if (controller.signal.aborted) return
        setState((s) => (s.board !== null && s.board.asOfSeq > next.asOfSeq ? { ...s, error: false } : { matchId, board: next, error: false }))
      },
      () => {
        if (!controller.signal.aborted) setState((s) => ({ ...s, error: true }))
      },
    )
    return () => controller.abort()
  }, [matchId, request])

  useEffect(() => {
    if (refreshMs <= 0 || matchId === null) return
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'hidden') setRequest((n) => n + 1)
    }, refreshMs)
    return () => window.clearInterval(timer)
  }, [refreshMs, matchId])

  if (state.board !== null) return { kind: 'ready', entries: state.board.entries }
  return state.error ? { kind: 'error' } : { kind: 'loading' }
}

/** Every started match's leaderboard, summed per fan. Null: not shown. A match whose board fails is left out. */
function useAllTimeBoard(matches: Match[] | null, api: PredictionsApi): BoardState {
  const [state, setState] = useState<BoardState>({ kind: 'loading' })
  const load = useEffectEvent((ids: string[], signal: AbortSignal) => Promise.allSettled(ids.map((id) => api.leaderboard(id, { signal }))))
  const key = matches === null ? null : matches.map((m) => m.id).join('|')

  useEffect(() => {
    if (key === null) return
    const controller = new AbortController()
    load(key === '' ? [] : key.split('|'), controller.signal).then((results) => {
      if (controller.signal.aborted) return
      const boards = results.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []))
      setState(results.length > 0 && boards.length === 0 ? { kind: 'error' } : { kind: 'ready', entries: allTimeEntries(boards) })
    })
    return () => controller.abort()
  }, [key])

  return state
}
