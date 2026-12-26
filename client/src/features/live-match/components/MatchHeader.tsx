import type { MatchStatus, Team } from '../../../api/types/match'
import type { LiveMatchSessionState } from '../live/session'
import { LiveConnectionIndicator } from './LiveConnectionIndicator'

const STATUS_TEXT: Record<MatchStatus, { label: string; className: string }> = {
  UPCOMING: { label: 'Upcoming', className: 'border-slate-700 text-slate-300' },
  LIVE: { label: 'In progress', className: 'border-rose-800 text-rose-300' },
  COMPLETED: { label: 'Completed', className: 'border-slate-700 text-slate-400' },
}

export interface MatchHeaderProps {
  name: string
  status: MatchStatus
  teams: readonly Team[]
  /** Current innings, when the match has a score. */
  innings: number | null
  battingTeamId: string | null
  sessionState: LiveMatchSessionState | null
}

export function MatchHeader({ name, status, teams, innings, battingTeamId, sessionState }: MatchHeaderProps) {
  const statusText = STATUS_TEXT[status]
  const battingTeam = teams.find((team) => team.id === battingTeamId) ?? null

  return (
    <header className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <span className={`w-fit rounded border px-2 py-0.5 text-xs font-semibold tracking-wide uppercase ${statusText.className}`}>{statusText.label}</span>
          <h2 className="text-xl font-semibold tracking-tight break-words text-slate-50 sm:text-2xl">{name}</h2>
        </div>
        <LiveConnectionIndicator state={sessionState} />
      </div>

      {teams.length > 0 && (
        <ul aria-label="Teams" className="flex flex-col gap-2 text-sm sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-3">
          {teams.map((team, i) => (
            <li key={team.id} className="flex items-center gap-2">
              {i > 0 && (
                <span aria-hidden="true" className="hidden text-slate-500 sm:inline">
                  v
                </span>
              )}
              <abbr title={team.name} className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-xs font-bold text-slate-200 no-underline">
                {team.shortName}
              </abbr>
              <span className={team.id === battingTeamId ? 'font-medium text-slate-100' : 'text-slate-400'}>{team.name}</span>
              {team.id === battingTeamId && <span className="text-xs font-medium text-emerald-400">batting</span>}
            </li>
          ))}
        </ul>
      )}

      {innings !== null && (
        <p className="text-sm text-slate-400">
          Innings {innings}
          {battingTeam !== null && <> · {battingTeam.name} batting</>}
        </p>
      )}
    </header>
  )
}
