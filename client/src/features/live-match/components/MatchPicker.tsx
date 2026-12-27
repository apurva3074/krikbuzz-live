import { useState } from 'react'
import type { Match, MatchStatus } from '../../../api/types/match'
import { matchCardView } from '../../home/matchCardView'

export interface MatchPickerProps {
  matches: readonly Match[]
  selectedId: string | null
  onSelect: (matchId: string) => void
  /** The tab shown, when the parent keeps it (otherwise the list keeps its own). */
  tab?: MatchTab
  onTabChange?: (tab: MatchTab) => void
}

export type MatchTab = 'All' | 'Live' | 'Upcoming' | 'Results'
type Tab = MatchTab

const TAB_STATUS: Record<Exclude<Tab, 'All'>, MatchStatus> = { Live: 'LIVE', Upcoming: 'UPCOMING', Results: 'COMPLETED' }
const EMPTY: Record<Tab, string> = {
  All: 'No matches are available.',
  Live: 'No matches are live right now.',
  Upcoming: 'No upcoming matches yet.',
  Results: 'No results yet.',
}

/**
 * The Match Centre's match list (the Matches section of the Match design):
 * tabs by status, one row per match with its score or start time, and a
 * toggle button to follow it.
 */
export function MatchPicker({ matches, selectedId, onSelect, tab: controlledTab, onTabChange }: MatchPickerProps) {
  const [ownTab, setOwnTab] = useState<Tab>('All')
  const tab = controlledTab ?? ownTab
  const setTab = (t: Tab) => {
    setOwnTab(t)
    onTabChange?.(t)
  }
  const shown = tab === 'All' ? matches : matches.filter((m) => m.status === TAB_STATUS[tab])

  return (
    <div className="flex flex-col gap-[26px] max-sm:gap-[18px]">
      <div className="flex flex-wrap items-center justify-between gap-x-8 gap-y-[18px] max-sm:gap-y-3.5">
        <h2 id="match-list-title" className="font-display text-section leading-none font-bold tracking-[-0.005em]">
          Matches
        </h2>
        <div role="group" aria-label="Show matches" className="flex gap-1 rounded-lg bg-kb-tab p-1 max-sm:w-full max-sm:max-w-[420px]">
          {(['All', 'Live', 'Upcoming', 'Results'] as const).map((t) => (
            <button
              key={t}
              type="button"
              aria-pressed={tab === t}
              onClick={() => setTab(t)}
              className={`min-h-11 cursor-pointer rounded-[5px] px-[clamp(12px,1.8vw,22px)] text-base font-semibold max-sm:min-h-10 max-sm:flex-1 max-sm:rounded-md max-sm:px-1 max-sm:text-secondary ${tab === t ? 'bg-white text-kb-ink max-sm:font-bold max-sm:shadow-[0_1px_3px_rgba(0,0,0,0.12)]' : 'bg-transparent text-kb-sub'}`}
            >
              {t}
            </button>
          ))}
        </div>
      </div>

      <div className="overflow-hidden rounded-[10px] bg-white max-sm:overflow-visible max-sm:rounded-none max-sm:bg-transparent">
        {shown.length === 0 ? (
          <p className="px-[clamp(18px,2.4vw,32px)] py-[22px] text-kb-sub max-sm:rounded-[10px] max-sm:bg-white max-sm:p-6 max-sm:text-center">{EMPTY[tab]}</p>
        ) : (
          <ul aria-label="Matches" className="m-0 list-none p-0 max-sm:flex max-sm:flex-col max-sm:gap-2.5">
            {shown.map((match) => (
              <MatchRow key={match.id} match={match} selected={match.id === selectedId} onSelect={onSelect} />
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}

function MatchRow({ match, selected, onSelect }: { match: Match; selected: boolean; onSelect: (id: string) => void }) {
  const view = matchCardView(match)
  const live = match.status === 'LIVE'
  return (
    <li
      className={`flex flex-wrap items-center gap-x-9 gap-y-3.5 border-b border-kb-rule px-[clamp(18px,2.4vw,32px)] py-[22px] text-kb-ink last:border-b-transparent max-sm:gap-x-5 max-sm:gap-y-3 max-sm:rounded-[10px] max-sm:border-b-0 max-sm:bg-white max-sm:p-4 ${selected ? 'bg-kb-hover shadow-[inset_4px_0_0_var(--color-kb-green)] max-sm:bg-[#e5f0e8]' : 'hover:bg-kb-hover'}`}
    >
      {/* Phones: status and details on one line across the card. */}
      <div className="min-w-[110px] flex-[0_1_130px] max-sm:flex max-sm:basis-full max-sm:items-baseline max-sm:gap-1.5">
        <div className={`font-bold max-sm:text-label max-sm:font-extrabold ${live ? 'text-kb-red-text' : 'text-kb-ink'}`}>{match.status}</div>
        <div className="text-label text-kb-sub2">
          <span aria-hidden="true" className="sm:hidden">· </span>
          {view.meta || view.label}
        </div>
      </div>
      <div className="flex flex-[1_1_290px] flex-col gap-1 max-sm:basis-full max-sm:gap-0">
        {view.sides.length === 0 ? (
          <span className="font-display text-player leading-[1.15] font-bold">{match.name}</span>
        ) : (
          view.sides.map((side) => (
            <div key={side.id} className="flex items-baseline gap-2.5">
              <span className={`flex-1 font-display text-player leading-[1.15] ${side.won || side.score ? 'font-bold' : 'font-semibold'}`}>{side.name}</span>
              <span className="text-label text-kb-sub2">{side.detail}</span>
              <span className="min-w-[74px] text-right font-display text-figure leading-[1.15] font-bold">{side.score}</span>
            </div>
          ))
        )}
      </div>
      <p className="flex-[1_1_220px] text-body leading-[1.4] max-sm:-mt-1.5 max-sm:basis-full max-sm:text-label max-sm:text-kb-sub">{view.note}</p>
      <button
        type="button"
        aria-pressed={selected}
        onClick={() => onSelect(match.id)}
        className={`inline-flex min-h-11 min-w-32 flex-none cursor-pointer items-center justify-center rounded-md border-2 border-kb-green px-4 text-base font-semibold max-sm:min-h-[46px] max-sm:flex-[1_1_140px] max-sm:text-body max-sm:font-bold ${selected ? 'bg-kb-green text-white' : 'bg-transparent text-kb-green hover:bg-white'}`}
      >
        <span className="sr-only">{match.name}: </span>
        {selected ? 'Following' : view.cta}
      </button>
    </li>
  )
}
