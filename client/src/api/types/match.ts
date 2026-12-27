/**
 * `GET /api/matches` (server/src/modules/matches/matches.catalog.ts,
 * MatchSummary; docs/api.md). Field names and nullability are the backend's.
 */

export const MATCH_STATUSES = ['UPCOMING', 'LIVE', 'COMPLETED'] as const
export type MatchStatus = (typeof MATCH_STATUSES)[number]

export const MATCH_FORMATS = ['T20', 'ODI', 'TEST'] as const
export type MatchFormat = (typeof MATCH_FORMATS)[number]

export const RESULT_TYPES = ['WON_BY_RUNS', 'WON_BY_WICKETS', 'TIE'] as const
export type ResultType = (typeof RESULT_TYPES)[number]

/**
 * The result of the match's most recently completed loop (`latestResult`).
 * For the looping demo match this is the previous loop's result while the
 * current one is live.
 */
/** An innings total as the result stores it. */
export interface InningsTotal {
  runs: number
  wickets: number
  legalBalls: number
}

export type MatchResult = {
  loopNo: number
  summary: string
  /** Each side's final innings total (team 1 batted first); null from a server that doesn't send them. */
  totals: { team1: InningsTotal; team2: InningsTotal } | null
} & (
  | { resultType: 'WON_BY_RUNS' | 'WON_BY_WICKETS'; winnerTeamId: string; margin: number }
  | { resultType: 'TIE'; winnerTeamId: null; margin: null }
)

/** One side of a match (`teams[]`). */
export interface Team {
  id: string
  name: string
  shortName: string
  /** True for the side batting in the match's current innings. */
  batting: boolean
}

/**
 * The persisted innings score of a match (its MatchState row). The backend
 * sends these as flat fields of the match.
 */
export interface MatchScore {
  /** Current innings: team 1 bats in odd innings, team 2 in even ones. */
  innings: number
  runs: number
  wickets: number
  /** Legal deliveries of the current innings (overs = legalBalls / 6). */
  legalBalls: number
  /** runs × 6 / legalBalls, rounded to 2 decimals by the backend; 0 before the first legal ball. */
  runRate: number
  /** Seq of the latest persisted ball of the match; 0 before the first. */
  lastSeq: number
}

/** A match without a MatchState row: every score field is null (never invented). */
export type NoMatchScore = { [K in keyof MatchScore]: null }

interface MatchIdentity {
  id: string
  name: string
  status: MatchStatus
  /** Null when not known. */
  venue: string | null
  format: MatchFormat
  /** Scheduled start (ISO 8601); null when not scheduled (the always-live demo match). */
  startsAt: string | null
  /** Null before any loop of the match has completed. */
  latestResult: MatchResult | null
  /** Team 1 first, then team 2. A side without a team is left out, so this can have 0, 1 or 2 entries. */
  teams: Team[]
  /** Id of the batting side, or null (no score yet, or that side has no team). */
  battingTeamId: string | null
}

/** One entry of `GET /api/matches`. Narrow on `lastSeq !== null` to read the score. */
export type Match = MatchIdentity & (MatchScore | NoMatchScore)

export interface MatchListResponse {
  matches: Match[]
}
