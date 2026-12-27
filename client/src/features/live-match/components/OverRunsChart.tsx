import type { BallEvent } from '../../../api/types/ball'
import { endsOver } from '../state/crease'
import { overRuns } from './overRuns'

/** Overs drawn as empty slots after the last one bowled, up to the innings limit. */
export interface OverRunsChartProps {
  balls: readonly BallEvent[]
  /** The innings' overs, when the limit is known (empty slots fill the rest). */
  totalOvers: number | null
}

/** "Runs in each over" for the current innings, from the live deliveries (Match design). */
export function OverRunsChart({ balls, totalOvers }: OverRunsChartProps) {
  const bars = overRuns(balls, endsOver)
  const shownTo = Math.max(totalOvers ?? 0, bars.at(-1)?.over ?? 0)
  const byOver = new Map(bars.map((b) => [b.over, b]))
  const known = bars.filter((b) => b.runs !== null)
  const max = Math.max(12, ...known.map((b) => b.runs!))
  const label =
    known.length === 0
      ? 'Runs per over: no complete overs known yet'
      : `Runs per over: ${known.map((b) => `over ${b.over} ${b.runs}${b.wicket ? ' with a wicket' : ''}`).join(', ')}`

  return (
    <section aria-labelledby="over-runs-title" className="rounded-[10px] bg-white px-[clamp(18px,2.2vw,26px)] py-[22px] text-kb-ink max-sm:rounded-xl max-sm:px-[18px] max-sm:py-5">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5">
        <h3 id="over-runs-title" className="font-display text-panel-title leading-[1.05] font-bold">
          Runs in each over
        </h3>
        <span className="inline-flex items-center gap-[7px] text-label text-kb-sub">
          <span aria-hidden="true" className="size-2.5 rounded-full bg-kb-red" />
          Wicket
        </span>
      </div>
      {shownTo === 0 ? (
        <p className="mt-3.5 text-kb-sub">The chart fills in as the overs are bowled.</p>
      ) : (
        <div role="img" aria-label={label} className="mt-3.5 flex h-[140px] items-end gap-[3px] max-sm:mt-4 max-sm:h-[130px]">
          {Array.from({ length: shownTo }, (_, i) => {
            const bar = byOver.get(i + 1)
            const runs = bar?.runs ?? null
            return (
              <div key={i} className="flex min-w-0 flex-1 flex-col items-center gap-1">
                <span className={`size-2.5 rounded-full bg-kb-red ${bar?.wicket ? 'block' : 'invisible'}`} />
                <span className="text-xs leading-[14px] font-semibold">{runs ?? ''}</span>
                <span
                  className={`w-full rounded-t-[2px] ${runs === null ? 'bg-kb-rule' : bar?.current ? 'bg-kb-ink' : 'bg-kb-bar'}`}
                  style={{ height: runs === null ? 3 : Math.max(3, Math.round((runs / max) * 96)) }}
                />
                <span className="text-xs leading-[14px] text-kb-sub2">{i + 1}</span>
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}
