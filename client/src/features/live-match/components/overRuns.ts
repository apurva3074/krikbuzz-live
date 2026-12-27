/**
 * Runs in each over of the current innings, for the "Runs in each over"
 * chart. Only the live state's recent deliveries are known, so an over is
 * counted only when its runs can be read from the backend's running totals
 * (`runsAfter`): the innings' first over, or one whose previous ball is
 * also known. Nothing is summed or guessed.
 */
import type { BallEvent } from '../../../api/types/ball'
import { groupByOver } from './deliveryFormat'

export interface OverRuns {
  /** One-based, as shown. */
  over: number
  /** Null when the over's start is older than the known deliveries. */
  runs: number | null
  wicket: boolean
  /** The over still being bowled. */
  current: boolean
}

export function overRuns(balls: readonly BallEvent[], overComplete: (ball: BallEvent) => boolean): OverRuns[] {
  const latest = balls.at(-1)
  if (latest === undefined) return []
  const groups = groupByOver(balls).filter((g) => g.loopNo === latest.loopNo && g.innings === latest.innings)
  return groups.map((group, i) => {
    const before = i > 0 ? groups[i - 1]!.balls.at(-1)! : null
    const last = group.balls.at(-1)!
    const start = group.over === 0 ? 0 : before !== null && before.over === group.over - 1 ? before.runsAfter : null
    return {
      over: group.over + 1,
      runs: start === null ? null : last.runsAfter - start,
      wicket: group.balls.some((b) => b.isWicket),
      current: group === groups.at(-1) && !overComplete(last),
    }
  })
}
