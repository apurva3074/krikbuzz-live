import type { BallEvent } from '../../../api/types/ball'
import type { Match, MatchScore, MatchStatus, Team } from '../../../api/types/match'
import type { ReadyMessage, ResumedMessage } from '../live/protocol'
import type { Crease } from './crease'

/** Most recent deliveries kept for the feed; older ones are dropped. */
export const RECENT_BALL_LIMIT = 120

/** The match's identity, from the match summary. Ball events never change it. */
export interface MatchInfo {
  id: string
  name: string
  /** As of the match summary: ball events carry no status. */
  status: MatchStatus
  teams: readonly Team[]
}

/** Innings limits, from a WebSocket `ready` message (the REST API does not expose them). */
export interface InningsLimits {
  maxLegalBalls: number
  maxWickets: number
}

/** The innings score as of `LiveMatch.cursor`. */
export type LiveScore = Omit<MatchScore, 'lastSeq'>

/**
 * - in-sync: every ball up to `cursor` has been applied, and none newer has been seen.
 * - gap: a ball newer than cursor + 1 arrived, so balls from `missingFromSeq`
 *   on are missing. Nothing newer is applied until they are recovered (see
 *   the `recover` action: `getBallHistory(matchId, { since: cursor })`).
 */
export type SyncStatus =
  | { kind: 'in-sync' }
  | { kind: 'gap'; missingFromSeq: number; latestSeenSeq: number }

export interface LiveMatch {
  match: MatchInfo
  /**
   * Authoritative score. From the match summary at hydration; after that,
   * from each applied ball's runsAfter/wicketsAfter/legalBallsAfter (the
   * backend's totals after that delivery, never summed here). Null for a
   * match with no score yet.
   */
  score: LiveScore | null
  battingTeamId: string | null
  /**
   * Provisional positions for the next delivery, derived from the latest
   * ball (see crease.ts) and replaced by the next ball's own positions.
   * Null when unknown: no ball yet, or a new innings whose openers no
   * event has named yet.
   */
  crease: Crease | null
  /** Innings limits once a `ready` snapshot has named them; null until then. */
  limits: InningsLimits | null
  /**
   * Runs to reach in the current (second) innings: from a `ready` snapshot,
   * or the first innings' final total + 1 (the simulator's rule) when its
   * last ball and the next innings' first ball were both applied here.
   * Null in a first innings, and when it is not known.
   */
  target: number | null
  /** Seq of the last applied ball (0 = none): the `since` for recovery. */
  cursor: number
  /** Most recent deliveries in ascending seq order, at most RECENT_BALL_LIMIT. */
  recentBalls: readonly BallEvent[]
  /** Player names seen in ball events, by player id. A null name never removes a known one. */
  playerNames: Readonly<Record<string, string>>
  sync: SyncStatus
}

/** Why an action changed nothing (the live data is kept as it was). */
export type Rejection =
  | { kind: 'wrong-match'; matchId: string }
  | { kind: 'invalid-event'; reason: string }
  | { kind: 'recovery-mismatch'; since: number; cursor: number }
  /** A `ready` snapshot is only applied at exactly the cursor (otherwise: re-hydrate). */
  | { kind: 'snapshot-mismatch'; lastSeq: number; cursor: number }

export type HydrationErrorKind = 'invalid-history' | 'history-does-not-connect' | 'history-incomplete'

export interface HydrationError {
  kind: HydrationErrorKind
  message: string
}

export type LiveMatchState =
  | { phase: 'empty' }
  | { phase: 'hydration-failed'; error: HydrationError }
  | { phase: 'live'; live: LiveMatch; lastRejection: Rejection | null }

/** A `getBallHistory(matchId, { since })` result together with the `since` it was requested with. */
export interface BallHistory {
  since: number
  balls: readonly BallEvent[]
}

export type LiveMatchAction =
  /** Start from a match summary and a history fetched for it (replaces any current state). */
  | { type: 'hydrate'; match: Match; history: BallHistory }
  /** One incoming ball event, not yet validated (e.g. a decoded WebSocket message). */
  | { type: 'ball'; event: unknown }
  /** Balls after the cursor, fetched to fill a gap. */
  | { type: 'recover'; history: BallHistory }
  /** A WebSocket `ready` snapshot (authoritative score, crease, limits and target at its lastSeq). */
  | { type: 'snapshot'; ready: ReadyMessage }
  /** A WebSocket `resumed` message: the replay reached replayedThroughSeq. */
  | { type: 'resumed'; resumed: ResumedMessage }
  /**
   * Ball `seq` exists but could not be used (it arrived invalid): if it is
   * ahead of the cursor, the balls from cursor + 1 are marked missing.
   */
  | { type: 'seen'; seq: number }
