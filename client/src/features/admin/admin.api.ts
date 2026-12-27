import { httpClient } from '../../api/client'
import { type HttpClient, isApiError } from '../../api/http'
import { parseBallEvent } from '../../api/matches.parse'
import type { BallEvent } from '../../api/types/ball'
import { field, readRecord } from '../../api/validate'

/**
 * `POST /api/matches/:id/simulate` (ADMIN): bowls the simulated match's next
 * ball now and returns it (docs/api.md). The server checks the role on
 * every request.
 */
export function simulateBall(matchId: string, client: HttpClient = httpClient): Promise<BallEvent> {
  return client.request(
    `/api/matches/${encodeURIComponent(matchId)}/simulate`,
    (data) => parseBallEvent(field(readRecord(data, 'response'), 'ball', 'response'), 'response.ball'),
    { method: 'POST' },
  )
}

export interface AdminApi {
  simulate(matchId: string): Promise<BallEvent>
}

export const defaultAdminApi: AdminApi = { simulate: (matchId) => simulateBall(matchId) }

/** What to tell the admin when bowling a ball failed. */
export function simulateErrorMessage(error: unknown): string {
  if (!isApiError(error)) return 'The ball could not be bowled.'
  if (error.kind === 'network') return 'Couldn’t reach the server. Check your connection and try again.'
  switch (error.status) {
    case 401:
      return 'Your sign-in has expired. Log in again.'
    case 403:
      return 'Your account is not an admin.'
    case 404:
      return 'This match no longer exists.'
    case 409:
      return 'The simulator doesn’t drive this match.'
    case 503:
      return 'The simulator is busy or unavailable. Try again in a few seconds.'
    default:
      return 'The ball could not be bowled.'
  }
}
