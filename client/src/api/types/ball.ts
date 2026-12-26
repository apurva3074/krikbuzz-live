/**
 * One persisted delivery, as `GET /api/matches/:id/balls` returns it and the
 * WebSocket sends it (server/src/modules/realtime/realtime.messages.ts,
 * ballEventSchema). Field names and nullability are the backend's.
 */

export const EXTRA_TYPES = ['WIDE', 'NO_BALL', 'BYE', 'LEG_BYE'] as const
export type ExtraType = (typeof EXTRA_TYPES)[number]

export const WICKET_TYPES = ['bowled', 'caught', 'lbw', 'stumped', 'hitWicket', 'runOut'] as const
export type WicketType = (typeof WICKET_TYPES)[number]

export interface BallEvent {
  type: 'ball'
  matchId: string
  /** Unique, gap-free per match (1, 2, 3, …); never resets across innings or loops. */
  seq: number
  /** Simulation loop (≥ 1): the demo match restarts after it ends, keeping seq. */
  loopNo: number
  innings: 1 | 2
  /** Zero-based over. */
  over: number
  /** (legal balls before this delivery) % 6 + 1; a wide or no-ball shares the number of the ball still to come. */
  ballInOver: number

  /** Positions before the delivery. */
  strikerId: string
  nonStrikerId: string
  bowlerId: string

  runsBat: number
  widePenalty: 0 | 1
  wideCompletedRuns: number
  noBallPenalty: 0 | 1
  byeRuns: number
  legByeRuns: number
  /** widePenalty + wideCompletedRuns + noBallPenalty + byeRuns + legByeRuns. */
  extraRuns: number
  /** runsBat + extraRuns. */
  totalRuns: number
  /** Primary extra (wide, then no-ball, then byes, then leg byes); null for none. */
  extraType: ExtraType | null
  /** False exactly for a wide or no-ball. */
  isLegal: boolean

  isWicket: boolean
  wicketType: WicketType | null
  /** The dismissed batter, exactly on a wicket. */
  playerOutId: string | null
  /** The incoming batter after a wicket; null when none comes in (or no wicket). */
  nextBatterId: string | null

  /** Display names; null when the id has no Player row or names were briefly unavailable. */
  strikerName: string | null
  nonStrikerName: string | null
  bowlerName: string | null
  /** Null whenever playerOutId is null. */
  playerOutName: string | null

  /** Innings score after this delivery. */
  runsAfter: number
  wicketsAfter: number
  legalBallsAfter: number
}

export interface BallHistoryResponse {
  balls: BallEvent[]
}
