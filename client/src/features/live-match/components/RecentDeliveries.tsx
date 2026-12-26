import type { BallEvent } from '../../../api/types/ball'
import { deliveryMark, deliveryMatchup, deliveryNumber, deliveryResult, dismissal, groupByOver, type DeliveryKind } from './deliveryFormat'

/** Overs shown; the live state keeps more deliveries than fit comfortably. */
export const RECENT_OVERS_SHOWN = 4

const CHIP_CLASSES: Record<DeliveryKind, string> = {
  wicket: 'border-rose-500 bg-rose-600 text-white',
  boundary: 'border-emerald-500 bg-emerald-950 text-emerald-300',
  extra: 'border-amber-600 bg-amber-950/60 text-amber-300',
  run: 'border-slate-600 bg-slate-800 text-slate-100',
  dot: 'border-slate-700 bg-slate-900 text-slate-400',
}

export interface RecentDeliveriesProps {
  balls: readonly BallEvent[]
}

/**
 * The latest deliveries from the live state, oldest first, grouped by over.
 * Every mark and line is derived from the ball events themselves.
 */
export function RecentDeliveries({ balls }: RecentDeliveriesProps) {
  const groups = groupByOver(balls).slice(-RECENT_OVERS_SHOWN)
  const latest = balls.at(-1)
  const showInnings = new Set(groups.map((group) => `${group.loopNo}-${group.innings}`)).size > 1

  return (
    <section aria-labelledby="recent-deliveries-title" className="flex flex-col gap-4 rounded-xl border border-slate-800 bg-slate-900/60 p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 id="recent-deliveries-title" className="text-xs font-semibold tracking-wide text-slate-400 uppercase">
          Recent deliveries
        </h3>
        <span className="text-xs text-slate-500">Generated from ball events</span>
      </div>

      {latest === undefined ? (
        <p className="text-sm text-slate-400">No deliveries yet.</p>
      ) : (
        <>
          <p className="text-sm text-slate-300" aria-label="Latest delivery">
            <span className="font-mono text-slate-500">{deliveryNumber(latest)}</span> {deliveryMatchup(latest)}: <span className="font-medium text-slate-100">{deliveryResult(latest)}</span>
            {dismissal(latest) !== null && <span className="text-rose-300"> ({dismissal(latest)})</span>}
          </p>

          <ol aria-label="Overs" className="flex flex-col gap-3">
            {groups.map((group) => (
              <li key={group.key} className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-4">
                <span className="w-24 shrink-0 text-xs font-medium text-slate-400">
                  {showInnings && <>Inn {group.innings} · </>}Over {group.over + 1}
                </span>
                <ol aria-label={`Over ${group.over + 1}`} className="flex min-w-0 flex-wrap gap-1.5">
                  {group.balls.map((ball) => {
                    const mark = deliveryMark(ball)
                    const description = `${deliveryNumber(ball)}: ${deliveryResult(ball)}`
                    return (
                      <li
                        key={ball.seq}
                        aria-label={description}
                        title={`${description}. ${deliveryMatchup(ball)}${dismissal(ball) === null ? '' : `. ${dismissal(ball)}`}`}
                        data-kind={mark.kind}
                        className={`flex h-8 min-w-8 items-center justify-center rounded-full border px-2 font-mono text-sm font-bold ${CHIP_CLASSES[mark.kind]}`}
                      >
                        {mark.label}
                      </li>
                    )
                  })}
                </ol>
              </li>
            ))}
          </ol>
        </>
      )}
    </section>
  )
}
