/**
 * Crease positions after a delivery, by the backend scoring engine's rules
 * (server/src/modules/scoring/scoring.engine.ts: completedRunningRuns,
 * nextCrease, and the currentBowlerId update in applyDelivery).
 *
 * A ball event carries the positions BEFORE the delivery; this derives the
 * provisional positions for the next one. The next ball event's own
 * strikerId/nonStrikerId/bowlerId are authoritative and replace them.
 */
import type { BallEvent } from '../../../api/types/ball'

export const BALLS_PER_OVER = 6

export interface Crease {
  strikerId: string
  nonStrikerId: string
  /** Bowler of the over in progress; null between overs (any eligible bowler may start the next). */
  bowlerId: string | null
}

type RunFields = Pick<BallEvent, 'runsBat' | 'wideCompletedRuns' | 'byeRuns' | 'legByeRuns'>

/**
 * Runs the batters actually ran, which decide strike rotation: penalty runs
 * never count, and a 4 or 6 off the bat is a boundary, not runs taken.
 */
export function completedRunningRuns(ball: RunFields): number {
  const batRunsRun = ball.runsBat === 4 || ball.runsBat === 6 ? 0 : ball.runsBat
  return batRunsRun + ball.wideCompletedRuns + ball.byeRuns + ball.legByeRuns
}

/** A legal delivery that completes an over. */
export function endsOver(ball: Pick<BallEvent, 'isLegal' | 'legalBallsAfter'>): boolean {
  return ball.isLegal && ball.legalBallsAfter % BALLS_PER_OVER === 0
}

/**
 * A wicket without an incoming batter: the engine only allows that when the
 * delivery ends the innings. (An innings ending on its ball limit or on the
 * target is not visible in a ball event: those limits are not part of it.)
 */
export function endsInningsByWicket(ball: Pick<BallEvent, 'isWicket' | 'nextBatterId'>): boolean {
  return ball.isWicket && ball.nextBatterId === null
}

/**
 * The positions for the next delivery of the same innings, or null when this
 * delivery visibly ended the innings (the next innings' openers are not in
 * the event). Order, as in the engine: rotate for completed runs, replace
 * the dismissed batter in whichever position they now hold, then rotate at
 * the end of the over.
 */
export function creaseAfter(ball: BallEvent): Crease | null {
  if (endsInningsByWicket(ball)) return null

  let strikerId = ball.strikerId
  let nonStrikerId = ball.nonStrikerId
  const swap = () => {
    ;[strikerId, nonStrikerId] = [nonStrikerId, strikerId]
  }

  if (completedRunningRuns(ball) % 2 === 1) swap()
  if (ball.playerOutId !== null && ball.nextBatterId !== null) {
    if (strikerId === ball.playerOutId) strikerId = ball.nextBatterId
    else nonStrikerId = ball.nextBatterId
  }
  const overEnds = endsOver(ball)
  if (overEnds) swap()

  return { strikerId, nonStrikerId, bowlerId: overEnds ? null : ball.bowlerId }
}
