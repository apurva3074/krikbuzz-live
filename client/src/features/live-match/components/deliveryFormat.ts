/**
 * Factual presentation of ball events: a short scorebook mark and a plain
 * description, both derived only from the event's own fields. Nothing here
 * is commentary, and no field the event lacks is filled in.
 */
import type { BallEvent, WicketType } from '../../../api/types/ball'

export type DeliveryKind = 'wicket' | 'boundary' | 'extra' | 'run' | 'dot'

export interface DeliveryMark {
  /** Scorebook notation: W, 4, 6, Wd, 2Wd, Nb, 5Nb, 1B, 2Lb, •, 1, 2, 3. */
  label: string
  kind: DeliveryKind
}

const WICKET_LABELS: Record<WicketType, string> = {
  bowled: 'bowled',
  caught: 'caught',
  lbw: 'LBW',
  stumped: 'stumped',
  hitWicket: 'hit wicket',
  runOut: 'run out',
}

/** The delivery's number within the innings in cricket notation: over.ball (e.g. 3.4). */
export function deliveryNumber(ball: Pick<BallEvent, 'over' | 'ballInOver'>): string {
  return `${ball.over}.${ball.ballInOver}`
}

export function deliveryMark(ball: BallEvent): DeliveryMark {
  if (ball.isWicket) return { label: 'W', kind: 'wicket' }
  if (ball.widePenalty === 1) return { label: ball.extraRuns > 1 ? `${ball.extraRuns}Wd` : 'Wd', kind: 'extra' }
  if (ball.noBallPenalty === 1) return { label: ball.totalRuns > 1 ? `${ball.totalRuns}Nb` : 'Nb', kind: 'extra' }
  if (ball.byeRuns > 0) return { label: `${ball.byeRuns}B`, kind: 'extra' }
  if (ball.legByeRuns > 0) return { label: `${ball.legByeRuns}Lb`, kind: 'extra' }
  if (ball.runsBat === 4 || ball.runsBat === 6) return { label: String(ball.runsBat), kind: 'boundary' }
  if (ball.runsBat === 0) return { label: '•', kind: 'dot' }
  return { label: String(ball.runsBat), kind: 'run' }
}

const runs = (n: number) => `${n} ${n === 1 ? 'run' : 'runs'}`

/** What happened, from the event's fields only (e.g. "Wide, 2 runs", "Four", "Wicket: caught"). */
export function deliveryResult(ball: BallEvent): string {
  const parts: string[] = []
  if (ball.widePenalty === 1) parts.push(`Wide, ${runs(ball.extraRuns)}`)
  else if (ball.noBallPenalty === 1) parts.push(ball.runsBat > 0 ? `No ball, ${runs(ball.runsBat)} off the bat` : 'No ball')
  if (ball.byeRuns > 0) parts.push(`${ball.byeRuns === 1 ? 'Bye' : 'Byes'}, ${runs(ball.byeRuns)}`)
  if (ball.legByeRuns > 0) parts.push(`${ball.legByeRuns === 1 ? 'Leg bye' : 'Leg byes'}, ${runs(ball.legByeRuns)}`)
  if (ball.widePenalty === 0 && ball.noBallPenalty === 0 && ball.byeRuns === 0 && ball.legByeRuns === 0) {
    if (ball.runsBat === 4) parts.push('Four')
    else if (ball.runsBat === 6) parts.push('Six')
    else if (ball.runsBat > 0) parts.push(runs(ball.runsBat))
    else if (!ball.isWicket) parts.push('Dot ball')
  }
  if (ball.wicketType !== null) parts.push(`Wicket: ${WICKET_LABELS[ball.wicketType]}`)
  return parts.join(' · ')
}

/** "Bowler to Striker", with honest placeholders when a name is unavailable. */
export function deliveryMatchup(ball: BallEvent): string {
  return `${ball.bowlerName ?? 'Unknown bowler'} to ${ball.strikerName ?? 'unknown batter'}`
}

/** The dismissed batter, when there was a wicket. */
export function dismissal(ball: BallEvent): string | null {
  if (ball.wicketType === null) return null
  return `${ball.playerOutName ?? 'Batter (name unavailable)'} ${WICKET_LABELS[ball.wicketType]}`
}

export interface OverGroup {
  key: string
  loopNo: number
  innings: 1 | 2
  /** Zero-based, as in the event. */
  over: number
  balls: BallEvent[]
}

/** Consecutive deliveries of the same loop, innings and over, in the order given (chronological). */
export function groupByOver(balls: readonly BallEvent[]): OverGroup[] {
  const groups: OverGroup[] = []
  for (const ball of balls) {
    const last = groups.at(-1)
    if (last !== undefined && last.loopNo === ball.loopNo && last.innings === ball.innings && last.over === ball.over) {
      last.balls.push(ball)
    } else {
      groups.push({ key: `${ball.loopNo}-${ball.innings}-${ball.over}-${ball.seq}`, loopNo: ball.loopNo, innings: ball.innings, over: ball.over, balls: [ball] })
    }
  }
  return groups
}
