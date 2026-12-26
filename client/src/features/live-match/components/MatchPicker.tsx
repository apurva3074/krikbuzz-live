import type { Match } from '../../../api/types/match'

export interface MatchPickerProps {
  matches: readonly Match[]
  selectedId: string | null
  onSelect: (matchId: string) => void
}

/** The available matches as a list of toggle buttons (minimal; the final match list comes later). */
export function MatchPicker({ matches, selectedId, onSelect }: MatchPickerProps) {
  return (
    <ul aria-label="Matches" className="flex flex-col gap-2">
      {matches.map((match) => {
        const selected = match.id === selectedId
        const sides = match.teams.map((team) => team.shortName).join(' v ')
        return (
          <li key={match.id}>
            <button
              type="button"
              aria-pressed={selected}
              onClick={() => onSelect(match.id)}
              className={`flex w-full flex-wrap items-center justify-between gap-2 rounded-lg border px-4 py-3 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400 ${
                selected ? 'border-emerald-500 bg-slate-800' : 'border-slate-800 bg-slate-900 hover:border-slate-600'
              }`}
            >
              <span className="font-medium text-slate-100">{match.name}</span>
              <span className="text-sm text-slate-400">
                {sides !== '' && <span className="mr-2">{sides}</span>}
                {match.status}
              </span>
            </button>
          </li>
        )
      })}
    </ul>
  )
}
