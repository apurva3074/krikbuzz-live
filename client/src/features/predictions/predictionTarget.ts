/**
 * Which over a user can predict next, derived from the live match state the
 * scoreboard already holds (no second copy of match state). Pure.
 *
 * The server is the authority (it checks the over under the MatchState row
 * lock); this only decides what the buttons offer:
 * - the current over once its first delivery has arrived is in progress, so
 *   the next over is offered; before that, the current over itself;
 * - after the last over of the first innings (or once it ended) the second
 *   innings' over 0; after the second innings, over 0 of the next loop.
 */
import type { LiveMatch } from '../live-match/state/liveMatch.types'

export interface OverRef {
  /** Null while no ball of the match has been seen (the server knows it). */
  loopNo: number | null
  innings: 1 | 2
  over: number
}

export interface PredictionWindow {
  /** The over the buttons predict, or null when none can be predicted now. */
  target: OverRef | null
  /** The over being bowled (its first delivery arrived), or null between overs. */
  inProgress: OverRef | null
}

const DEFAULT_MAX_LEGAL_BALLS = 120
const DEFAULT_MAX_WICKETS = 10

export function sameOver(a: Pick<OverRef, 'loopNo' | 'innings' | 'over'>, b: Pick<OverRef, 'loopNo' | 'innings' | 'over'>): boolean {
  return a.innings === b.innings && a.over === b.over && (a.loopNo === null || b.loopNo === null || a.loopNo === b.loopNo)
}

export function predictionWindow(live: LiveMatch | null, fallbackLoopNo: number | null = null): PredictionWindow {
  if (live === null || live.score === null) return { target: null, inProgress: null }
  const { score, limits, recentBalls, target: runsTarget } = live
  const maxLegalBalls = limits?.maxLegalBalls ?? DEFAULT_MAX_LEGAL_BALLS
  const maxWickets = limits?.maxWickets ?? DEFAULT_MAX_WICKETS
  const maxOvers = Math.ceil(maxLegalBalls / 6)
  const last = recentBalls.at(-1) ?? null
  const loopNo = last?.loopNo ?? fallbackLoopNo
  const innings: 1 | 2 = score.innings === 2 ? 2 : 1

  const nextInnings = (): OverRef =>
    innings === 1 ? { loopNo, innings: 2, over: 0 } : { loopNo: loopNo === null ? null : loopNo + 1, innings: 1, over: 0 }

  const ended =
    score.legalBalls >= maxLegalBalls || score.wickets >= maxWickets || (innings === 2 && runsTarget !== null && score.runs >= runsTarget)
  if (ended) return { target: nextInnings(), inProgress: null }

  const currentOver = Math.floor(score.legalBalls / 6)
  const started = last !== null && last.innings === innings && last.over === currentOver && (loopNo === null || last.loopNo === loopNo)
  const inProgress: OverRef | null = started ? { loopNo, innings, over: currentOver } : null
  if (!started) return { target: { loopNo, innings, over: currentOver }, inProgress }
  if (currentOver + 1 < maxOvers) return { target: { loopNo, innings, over: currentOver + 1 }, inProgress }
  // The last over is being bowled: only innings 2's first over can be predicted, during innings 1.
  return { target: innings === 1 ? nextInnings() : null, inProgress }
}

/** "Over 7" for the zero-based over 6: overs are shown counted from 1. */
export function overLabel(ref: Pick<OverRef, 'innings' | 'over'>): string {
  return `Innings ${ref.innings}, over ${ref.over + 1}`
}
