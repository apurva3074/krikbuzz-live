import type { Match } from '../../api/types/match'
import { MATCHES_HASH } from '../../app/navigation'
import { LiveIndicator, MatchCard } from './MatchCard'
import { type FormatOptions, groupMatches } from './matchCardView'
import { type LoadMatches, useMatchList } from './useMatchList'

export interface MatchDashboardProps {
  /** Injectable for tests; defaults to `GET /api/matches`. */
  loadMatches?: LoadMatches
  /** How often to refresh the scores; 0 turns refreshing off. */
  refreshMs?: number
  /** For tests: a fixed clock and time zone for start times. */
  formatOptions?: FormatOptions
}

const SECTIONS = [
  { key: 'live', title: 'Live', empty: 'No matches are live right now.' },
  { key: 'upcoming', title: 'Upcoming', empty: 'No upcoming matches yet.' },
  { key: 'completed', title: 'Completed', empty: 'No results yet.' },
] as const

/** The Home dashboard's match list: Live, Upcoming and Completed sections of match cards, refreshed quietly. */
export function MatchDashboard({ loadMatches, refreshMs, formatOptions }: MatchDashboardProps) {
  const { state, retry } = useMatchList(loadMatches, refreshMs)

  return (
    <section aria-labelledby="home-matches" className="py-[clamp(52px,6.5vw,84px)]">
      <div className="mx-auto flex max-w-[1200px] flex-col gap-[clamp(32px,4vw,48px)] px-[clamp(16px,3.2vw,40px)]">
        <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-3">
          <h2 id="home-matches" className="font-display text-[clamp(36px,4.2vw,54px)] leading-none font-bold tracking-[-0.005em]">
            Matches
          </h2>
          <a href={MATCHES_HASH} className="text-[17px] font-semibold text-kb-green underline underline-offset-4 hover:text-kb-green-dark">
            Open the Match Centre
          </a>
        </div>

        {state.kind === 'loading' && <p className="rounded-[10px] bg-white px-6 py-[22px] text-kb-sub">Loading matches…</p>}

        {state.kind === 'error' && (
          <p role="alert" className="flex flex-wrap items-center gap-4 rounded-[10px] bg-white px-6 py-[22px] text-kb-sub">
            Couldn&apos;t load the matches.
            <button
              type="button"
              onClick={retry}
              className="min-h-11 cursor-pointer rounded-md border-2 border-kb-green px-4 font-semibold text-kb-green hover:bg-kb-hover"
            >
              Try again
            </button>
          </p>
        )}

        {state.kind === 'ready' && (
          <>
            {state.stale && (
              <p role="status" className="-mb-4 text-[15px] text-kb-sub">
                Couldn&apos;t refresh the scores. Showing the last update.
              </p>
            )}
            <DashboardSections matches={state.matches} formatOptions={formatOptions} />
          </>
        )}
      </div>
    </section>
  )
}

function DashboardSections({ matches, formatOptions }: { matches: Match[]; formatOptions?: FormatOptions }) {
  const groups = groupMatches(matches)
  return SECTIONS.map(({ key, title, empty }) => {
    const shown = groups[key]
    const headingId = `home-${key}`
    return (
      <section key={key} aria-labelledby={headingId} className="flex flex-col gap-4">
        <h3 id={headingId} className="flex items-center gap-3 font-display text-[30px] leading-none font-bold">
          {key === 'live' && shown.length > 0 ? <LiveIndicator label={title} /> : title}
          <span aria-hidden="true" className="rounded-full bg-kb-tab px-2.5 py-0.5 font-body text-[15px] font-semibold text-kb-sub">
            {shown.length}
          </span>
          <span className="sr-only">
            , {shown.length} {shown.length === 1 ? 'match' : 'matches'}
          </span>
        </h3>
        {shown.length === 0 ? (
          <p className="rounded-[10px] bg-white px-6 py-[22px] text-kb-sub">{empty}</p>
        ) : (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(min(340px,100%),1fr))] gap-5">
            {shown.map((match) => (
              <MatchCard key={match.id} match={match} formatOptions={formatOptions} />
            ))}
          </div>
        )}
      </section>
    )
  })
}
