import { useState } from 'react'
import type { BallEvent } from '../../../api/types/ball'
import { deliveryMark, deliveryMatchup, deliveryNumber, deliveryResult, dismissal, type DeliveryKind } from './deliveryFormat'

/** Deliveries listed before "See every ball". */
export const FEED_LENGTH = 7

const CHIP: Record<DeliveryKind, string> = {
  wicket: 'border-kb-red bg-kb-red text-white',
  boundary: 'border-kb-yellow bg-kb-yellow text-kb-ink',
  extra: 'border-[#b98900] bg-[#fff3c4] text-[#5c4600]',
  run: 'border-[#a9b8af] bg-white text-kb-ink',
  dot: 'border-[#a9b8af] bg-white text-kb-ink',
}

export interface DeliveryFeedProps {
  balls: readonly BallEvent[]
  /** AI commentary lines by ball seq; a ball without one shows its result only. */
  commentary?: ReadonlyMap<number, string>
}

/**
 * "Ball by ball" (Match Centre V2): the latest deliveries, newest first, each
 * with its scorebook mark, number, bowler and batter, result, and its AI
 * commentary line when there is one. "See every ball" lists every delivery
 * the page holds.
 */
export function DeliveryFeed({ balls, commentary }: DeliveryFeedProps) {
  const [all, setAll] = useState(false)
  const newest = [...balls].reverse()
  const shown = all ? newest : newest.slice(0, FEED_LENGTH)

  return (
    <section aria-labelledby="ball-by-ball-title" className="min-w-0 rounded-[10px] bg-white px-[clamp(18px,2.2vw,26px)] py-[22px] text-kb-ink max-sm:rounded-xl max-sm:px-[18px] max-sm:py-5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 id="ball-by-ball-title" className="font-display text-panel-title leading-[1.05] font-bold">
          Ball by ball
        </h2>
        <span className="text-label text-kb-sub2">Commentary written by AI</span>
      </div>
      {shown.length === 0 ? (
        <p className="mt-3 text-kb-sub">No deliveries yet. They appear here as they are bowled.</p>
      ) : (
        <ol aria-label="Ball by ball" className="mt-2 list-none p-0">
          {shown.map((ball) => {
            const mark = deliveryMark(ball)
            const line = commentary?.get(ball.seq) ?? dismissal(ball)
            return (
              <li key={ball.seq} className="flex items-start gap-3.5 border-b border-kb-rule2 py-4 last:border-b-0 max-sm:py-3.5">
                <span
                  aria-hidden="true"
                  data-kind={mark.kind}
                  className={`inline-flex h-11 min-w-11 max-sm:h-10 max-sm:min-w-10 flex-none items-center justify-center rounded-full border-2 px-2 font-display text-chip-lg leading-none font-bold ${CHIP[mark.kind]}`}
                >
                  {mark.label}
                </span>
                <div className="min-w-0">
                  <div className="text-body leading-[1.35] font-bold max-sm:text-secondary max-sm:leading-[1.45]">
                    {deliveryNumber(ball)} {deliveryMatchup(ball)} <span className="font-medium text-kb-sub2">· {deliveryResult(ball)}</span>
                  </div>
                  {line !== null && <p className="mt-[3px] text-base leading-[1.45] text-kb-sub max-sm:mt-1 max-sm:text-secondary max-sm:leading-normal">{line}</p>}
                </div>
              </li>
            )
          })}
        </ol>
      )}
      {balls.length > FEED_LENGTH && (
        <button
          type="button"
          aria-expanded={all}
          onClick={() => setAll((a) => !a)}
          className="mt-3.5 inline-flex min-h-[46px] max-sm:mt-[18px] max-sm:min-h-11 max-sm:text-secondary cursor-pointer items-center justify-center rounded-md border-2 border-kb-green bg-white px-[18px] text-base font-bold text-kb-green hover:bg-[#eaf1ec]"
        >
          {all ? 'Show fewer balls' : 'See every ball'}
        </button>
      )}
    </section>
  )
}
