import type { ReactNode } from 'react'
import type { Crease } from '../state/crease'

type Names = Readonly<Record<string, string>>

function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="flex flex-col gap-3 rounded-xl border border-slate-800 bg-slate-900/60 p-5">
      <h3 className="text-xs font-semibold tracking-wide text-slate-400 uppercase">{title}</h3>
      {children}
    </section>
  )
}

/** A player's name, or an honest placeholder with the id the backend sent. */
function PlayerName({ id, names }: { id: string; names: Names }) {
  const name = names[id]
  if (name !== undefined) return <span className="font-medium text-slate-100">{name}</span>
  return (
    <span className="flex flex-wrap items-baseline gap-x-2">
      <span className="text-slate-300 italic">Name unavailable</span>
      <span className="font-mono text-xs text-slate-500">{id}</span>
    </span>
  )
}

/**
 * The batters for the next delivery (from the live state's crease). The
 * backend sends no per-batter runs or balls, so none are shown.
 */
export function BattingCard({ crease, names }: { crease: Crease | null; names: Names }) {
  return (
    <Card title="Batting">
      {crease === null ? (
        <p className="text-sm text-slate-400">The batters are shown with the next delivery.</p>
      ) : (
        <ul className="flex flex-col gap-2">
          <li className="flex items-center gap-3" aria-label="Striker">
            <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-emerald-400" />
            <PlayerName id={crease.strikerId} names={names} />
            <span className="ml-auto shrink-0 text-xs font-medium text-emerald-400">On strike</span>
          </li>
          <li className="flex items-center gap-3" aria-label="Non-striker">
            <span aria-hidden="true" className="size-2 shrink-0 rounded-full border border-slate-500" />
            <PlayerName id={crease.nonStrikerId} names={names} />
            <span className="ml-auto shrink-0 text-xs text-slate-500">Non-striker</span>
          </li>
        </ul>
      )}
    </Card>
  )
}

/** The bowler of the over in progress. The backend sends no bowling figures, so none are shown. */
export function BowlingCard({ crease, names }: { crease: Crease | null; names: Names }) {
  return (
    <Card title="Bowling">
      {crease === null ? (
        <p className="text-sm text-slate-400">The bowler is not known yet.</p>
      ) : crease.bowlerId === null ? (
        <p className="text-sm text-slate-400">Between overs: the next bowler is not known yet.</p>
      ) : (
        <p className="flex items-center gap-3" aria-label="Current bowler">
          <PlayerName id={crease.bowlerId} names={names} />
          <span className="ml-auto shrink-0 text-xs text-slate-500">This over</span>
        </p>
      )}
    </Card>
  )
}
