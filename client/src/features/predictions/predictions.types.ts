/**
 * Predictions and leaderboard as the backend sends them
 * (server/src/modules/predictions; docs/api.md "Predictions and leaderboard").
 */
import type { LeaderboardEntry } from '../live-match/live/protocol'

/** Runs scored in one over (extras included), in bucket order. */
export const BUCKETS = ['0-5', '6-10', '11+'] as const
export type Bucket = (typeof BUCKETS)[number]

export const PREDICTION_STATUSES = ['PENDING', 'SETTLED', 'VOID'] as const
export type PredictionStatus = (typeof PREDICTION_STATUSES)[number]

export interface Prediction {
  id: string
  matchId: string
  /** The server's loop number (never chosen by the client). */
  loopNo: number
  innings: 1 | 2
  /** Zero-based, like ball events. */
  over: number
  bucket: Bucket
  status: PredictionStatus
  points: number
  /** Runs scored in the over, once SETTLED. */
  actualRuns: number | null
  createdAt: string
  settledAt: string | null
}

export interface MyPredictions {
  matchId: string
  /** The match's current loop (null without live state). */
  currentLoopNo: number | null
  /** Newest over first. */
  predictions: Prediction[]
}

export interface Leaderboard {
  matchId: string
  /** Orders leaderboards: newer data never has a lower value. */
  asOfSeq: number
  entries: LeaderboardEntry[]
}

export interface PredictionRequest {
  innings: 1 | 2
  over: number
  bucket: Bucket
}

export type { LeaderboardEntry }
