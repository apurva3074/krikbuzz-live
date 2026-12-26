import { httpClient } from './client'
import type { HttpClient } from './http'
import { parseBallHistoryResponse, parseMatchListResponse } from './matches.parse'
import type { BallEvent } from './types/ball'
import type { Match } from './types/match'
import { INT4_MAX } from './validate'

/** The backend's bound on a match id (matches.routes.ts MAX_MATCH_ID_LENGTH). */
export const MAX_MATCH_ID_LENGTH = 64

/**
 * `GET /api/matches`: every match, oldest first, validated. `[]` only when
 * the backend sent an empty list; any failure rejects with an ApiError.
 */
export function getMatches(options: { signal?: AbortSignal } = {}, client: HttpClient = httpClient): Promise<Match[]> {
  return client.get('/api/matches', parseMatchListResponse, options)
}

export interface BallHistoryOptions {
  /** Return balls with seq > since (default 0: the whole history). */
  since?: number
  signal?: AbortSignal
}

/**
 * `GET /api/matches/:id/balls?since=<since>`: every ball after `since`, in
 * seq order, validated to be exactly since+1, since+2, …
 *
 * The backend applies no limit, so the whole history after `since` is
 * returned. A response cut off mid-stream arrives as incomplete JSON and
 * rejects with a retryable `invalid-response` ApiError, never as `[]`.
 * An invalid `matchId` or `since` rejects with a RangeError before any request.
 */
export async function getBallHistory(
  matchId: string,
  options: BallHistoryOptions = {},
  client: HttpClient = httpClient,
): Promise<BallEvent[]> {
  const { since = 0, signal } = options
  if (matchId.length === 0 || matchId.length > MAX_MATCH_ID_LENGTH) {
    throw new RangeError(`matchId must be 1 to ${MAX_MATCH_ID_LENGTH} characters`)
  }
  if (!Number.isInteger(since) || since < 0 || since > INT4_MAX) {
    throw new RangeError(`since must be an integer from 0 to ${INT4_MAX}, got ${since}`)
  }
  const path = `/api/matches/${encodeURIComponent(matchId)}/balls?since=${since}`
  return client.get(path, (data) => parseBallHistoryResponse(data, { matchId, since }), { signal })
}
