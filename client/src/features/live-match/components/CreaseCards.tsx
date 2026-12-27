import type { ReactNode } from 'react'
import type { Crease } from '../state/crease'

type Names = Readonly<Record<string, string>>

const name = 'font-display text-player leading-[1.2] font-bold'

function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="flex flex-col">
      <h3 className="text-label leading-[30px] font-medium text-kb-mute">{title}</h3>
      {children}
    </section>
  )
}

/** A player's name, or an honest placeholder with the id the backend sent. */
function PlayerName({ id, names }: { id: string; names: Names }) {
  const known = names[id]
  if (known !== undefined) return <span className={name}>{known}</span>
  return (
    <span className="flex flex-wrap items-baseline gap-x-2">
      <span className="text-kb-mute italic">Name unavailable</span>
      <span className="font-mono text-xs text-kb-mute">{id}</span>
    </span>
  )
}

/**
 * The batters for the next delivery (from the live state's crease), the one
 * on strike in yellow. The backend sends no per-batter runs or balls, so none
 * are shown.
 */
export function BattingCard({ crease, names }: { crease: Crease | null; names: Names }) {
  return (
    <Card title="Batting">
      {crease === null ? (
        <p className="text-label text-kb-mute">The batters are shown with the next delivery.</p>
      ) : (
        <ul className="flex flex-col">
          <li className="flex flex-wrap items-baseline gap-x-2 text-kb-yellow" aria-label="Striker">
            <PlayerName id={crease.strikerId} names={names} />
            <span className="text-label font-medium">on strike</span>
          </li>
          <li className="text-white" aria-label="Non-striker">
            <PlayerName id={crease.nonStrikerId} names={names} />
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
        <p className="text-label text-kb-mute">The bowler is not known yet.</p>
      ) : crease.bowlerId === null ? (
        <p className="text-label text-kb-mute">Between overs: the next bowler is not known yet.</p>
      ) : (
        <p className="text-white" aria-label="Current bowler">
          <PlayerName id={crease.bowlerId} names={names} />
        </p>
      )}
    </Card>
  )
}
