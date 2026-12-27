import type { Match } from '../../api/types/match'
import { matchHash } from '../../app/navigation'
import { type FormatOptions, matchCardView } from './matchCardView'

/** A pulsing red dot and "Live"; the pulse respects reduced motion. */
export function LiveIndicator({ label = 'Live' }: { label?: string }) {
  return (
    <span className="inline-flex items-center gap-2 font-bold text-kb-red-text">
      <span aria-hidden="true" className="relative flex size-2.5">
        <span className="absolute inline-flex size-full rounded-full bg-kb-red opacity-75 motion-safe:animate-ping" />
        <span className="relative inline-flex size-2.5 rounded-full bg-kb-red" />
      </span>
      {label}
    </span>
  )
}

export interface MatchCardProps {
  match: Match
  /** For tests: a fixed clock and time zone for the start time. */
  formatOptions?: FormatOptions
}

/** One match on the Home dashboard: status, format and venue, both sides with their score, and a link into the Match Centre. */
export function MatchCard({ match, formatOptions }: MatchCardProps) {
  const view = matchCardView(match, formatOptions)
  const live = view.status === 'LIVE'
  const names = view.sides.map((s) => s.name).join(' v ')
  const titleId = `match-card-${match.id}`

  return (
    <article
      aria-labelledby={titleId}
      className={`flex flex-col gap-4 rounded-[10px] bg-white p-[clamp(18px,2vw,24px)] ${live ? 'ring-2 ring-kb-red/70' : 'ring-1 ring-kb-rule'}`}
    >
      <div className="flex items-center justify-between gap-3 text-[15px]">
        {live ? <LiveIndicator /> : <span className="font-bold text-kb-ink">{view.label}</span>}
        {view.meta !== '' && <span className="truncate text-kb-sub2">{view.meta}</span>}
      </div>

      <h4 id={titleId} className="sr-only">
        {names === '' ? match.name : `${names}, ${view.label}`}
      </h4>
      <p className="-mt-2 truncate text-[15px] text-kb-sub2" aria-hidden="true">
        {match.name}
      </p>

      {view.sides.length === 0 ? (
        <p className="font-display text-[27px] leading-[1.15] font-bold">Teams to be confirmed</p>
      ) : (
        <ul aria-label="Teams" className="flex flex-col gap-1.5">
          {view.sides.map((side) => (
            <li key={side.id} className="flex items-baseline gap-2.5">
              <span className={`min-w-0 flex-1 truncate font-display text-[27px] leading-[1.15] font-bold ${view.status === 'COMPLETED' && !side.won && match.latestResult?.resultType !== 'TIE' ? 'text-kb-sub2' : ''}`}>
                {side.name}
                {side.batting && <span className="sr-only"> (batting)</span>}
                {side.won && <span className="sr-only"> (won)</span>}
              </span>
              {side.batting && <span aria-hidden="true" title="Batting" className="size-2 shrink-0 self-center rounded-full bg-kb-green" />}
              {side.detail !== null && <span className="text-[15px] whitespace-nowrap text-kb-sub2">{side.detail}</span>}
              <span className="min-w-[74px] text-right font-display text-[29px] leading-[1.15] font-bold tabular-nums">{side.score ?? ''}</span>
            </li>
          ))}
        </ul>
      )}

      <div className="flex flex-col gap-1">
        <p className={`text-[17px] leading-[1.4] ${view.status === 'COMPLETED' ? 'font-semibold' : ''}`}>{view.note}</p>
        {view.previousResult !== null && <p className="text-[15px] text-kb-sub2">{view.previousResult}</p>}
      </div>

      <a
        href={matchHash(match.id)}
        aria-label={names ? `${view.cta}, ${names}` : view.cta}
        className={`mt-auto inline-flex min-h-11 items-center justify-center rounded-md px-4 text-base font-semibold focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-[#2f6bff] ${
          live ? 'bg-kb-green text-white hover:bg-kb-green-dark' : 'border-2 border-kb-green text-kb-green hover:text-kb-green-dark'
        }`}
      >
        {view.cta}
      </a>
    </article>
  )
}
