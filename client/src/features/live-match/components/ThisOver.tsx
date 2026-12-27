import type { BallEvent } from '../../../api/types/ball'
import { endsOver } from '../state/crease'
import { deliveryMark, deliveryMatchup, deliveryNumber, deliveryResult, dismissal, groupByOver, type DeliveryKind } from './deliveryFormat'
import { overRuns } from './overRuns'

const CHIP: Record<DeliveryKind, string> = {
  wicket: 'border-kb-red bg-kb-red text-white',
  boundary: 'border-kb-yellow bg-kb-yellow text-kb-ink',
  extra: 'border-kb-yellow bg-kb-night2 text-kb-yellow',
  run: 'border-kb-line2 bg-kb-night2 text-white',
  dot: 'border-kb-line2 bg-kb-night2 text-white',
}

const chip = 'max-sm:h-10 max-sm:min-w-10 inline-flex h-[42px] min-w-[42px] flex-none items-center justify-center rounded-full border-2 px-1.5 font-display text-chip leading-none font-bold'

/**
 * The latest over on the scoreboard (Match Centre V2): its number, its runs
 * so far, and a chip per delivery, with empty slots for the legal balls
 * still to come. A finished over stays until the next one starts.
 */
export function ThisOver({ balls }: { balls: readonly BallEvent[] }) {
  const group = groupByOver(balls).at(-1)
  if (group === undefined) return <p className="mt-3.5 text-label text-kb-mute">No deliveries yet.</p>

  const last = group.balls.at(-1)!
  const finished = endsOver(last)
  const runs = overRuns(balls, endsOver).at(-1)?.runs ?? null
  const legal = group.balls.filter((b) => b.isLegal).length
  const title = `${group.innings === 2 && balls.some((b) => b.innings === 1) ? 'Innings 2, over' : 'Over'} ${group.over + 1}`

  return (
    <div className="flex flex-col">
      <h3 className="mt-3.5 text-label leading-[30px] font-medium text-kb-mute">
        {finished ? `${title} · finished` : title}
      </h3>
      {runs !== null && (
        <p className="text-base text-kb-mute2">
          {runs} {runs === 1 ? 'run' : 'runs'} {finished ? 'in the over' : 'this over'}
        </p>
      )}
      <ol aria-label={`Over ${group.over + 1}`} className="mt-2 flex min-w-0 flex-wrap gap-1.5">
        {group.balls.map((ball) => {
          const mark = deliveryMark(ball)
          const description = `${deliveryNumber(ball)}: ${deliveryResult(ball)}`
          const out = dismissal(ball)
          return (
            <li key={ball.seq} aria-label={description} title={`${description}. ${deliveryMatchup(ball)}${out === null ? '' : `. ${out}`}`} data-kind={mark.kind} className={`${chip} ${CHIP[mark.kind]}`}>
              {mark.label}
            </li>
          )
        })}
        {!finished &&
          Array.from({ length: Math.max(0, 6 - legal) }, (_, i) => <li key={`slot-${i}`} aria-hidden="true" className={`${chip} border-kb-line2 bg-transparent`} />)}
      </ol>
    </div>
  )
}
