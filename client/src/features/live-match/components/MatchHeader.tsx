import type { ReactNode } from 'react'
import type { MatchStatus, Team } from '../../../api/types/match'
import type { LiveMatchSessionState } from '../live/session'
import { liveIndicator } from './liveStatus'

const STATUS_TEXT: Record<MatchStatus, { label: string; className: string }> = {
  UPCOMING: { label: 'Upcoming', className: 'bg-white text-kb-ink' },
  LIVE: { label: 'Live', className: 'bg-kb-red text-white' },
  COMPLETED: { label: 'Completed', className: 'bg-kb-night text-white' },
}

const ORDINAL = ['', '1st', '2nd']

export interface MatchHeaderProps {
  name: string
  status: MatchStatus
  teams: readonly Team[]
  /** Current innings, when the match has a score. */
  innings: number | null
  battingTeamId: string | null
  sessionState: LiveMatchSessionState | null
  /** Beside the title (the page puts "All matches" here). */
  aside?: ReactNode
}

/**
 * The Match Centre's title (V2): the teams in large type, then the status,
 * who is batting in which innings, the match's name and the live connection.
 */
export function MatchHeader({ name, status, teams, innings, battingTeamId, sessionState, aside }: MatchHeaderProps) {
  const statusText = STATUS_TEXT[status]
  const battingTeam = teams.find((team) => team.id === battingTeamId) ?? null
  const title = teams.length === 2 ? `${teams[0]!.name} v\u00a0${teams[1]!.name}` : name
  const connection = liveIndicator(sessionState)

  return (
    <header className="flex flex-wrap items-end justify-between gap-x-8 gap-y-4 text-white max-sm:items-start">
      <div className="min-w-0 flex-[1_1_320px]">
        <h2 className="font-display text-match-title leading-none font-bold text-balance break-words">{title}</h2>
        <p className="mt-3.5 flex flex-wrap items-center gap-x-4 gap-y-2 text-base max-sm:mt-3 max-sm:gap-x-3.5 max-sm:text-secondary">
          <span className={`inline-flex min-h-7 items-center rounded px-2.5 font-bold ${statusText.className}`}>{statusText.label}</span>
          {innings !== null && (
            <span className="font-semibold">
              {battingTeam !== null ? `${battingTeam.name} batting, ` : ''}
              {ORDINAL[innings] ?? `Innings ${innings}`} innings
            </span>
          )}
          {title !== name && <span className="text-[#ddede3]">{name}</span>}
          <span role="status" className="inline-flex items-center gap-2 text-[#ddede3]">
            <span
              aria-hidden="true"
              className={`size-[9px] rounded-full ${connection.tone === 'positive' ? 'bg-white' : connection.tone === 'negative' ? 'bg-kb-red' : connection.tone === 'warning' ? 'bg-kb-yellow' : 'bg-kb-mute'}`}
            />
            {connection.label === 'Live' ? 'Live updates connected' : connection.label}
          </span>
        </p>
      </div>
      {aside}
    </header>
  )
}
