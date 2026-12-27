import type { Match } from '../../api/types/match'
import type { Prediction } from '../predictions/predictions.types'

/** Points for a prediction in the right range (predictions.scoring.ts). */
export const CORRECT_POINTS = 10

export interface MatchRecord {
  matchId: string
  matchName: string
  predictions: number
  /** Settled with the right range. */
  correct: number
  settled: number
  pending: number
  points: number
}

/** One match's line of the profile's record, from the user's predictions for it. */
export function matchRecord(match: Pick<Match, 'id' | 'name'>, predictions: readonly Prediction[]): MatchRecord {
  const settled = predictions.filter((p) => p.status === 'SETTLED')
  return {
    matchId: match.id,
    matchName: match.name,
    predictions: predictions.length,
    correct: settled.filter((p) => p.points === CORRECT_POINTS).length,
    settled: settled.length,
    pending: predictions.filter((p) => p.status === 'PENDING').length,
    points: predictions.reduce((sum, p) => sum + p.points, 0),
  }
}

export function totals(records: readonly MatchRecord[]): Omit<MatchRecord, 'matchId' | 'matchName'> {
  const sum = (key: 'predictions' | 'correct' | 'settled' | 'pending' | 'points') => records.reduce((n, r) => n + r[key], 0)
  return { predictions: sum('predictions'), correct: sum('correct'), settled: sum('settled'), pending: sum('pending'), points: sum('points') }
}
