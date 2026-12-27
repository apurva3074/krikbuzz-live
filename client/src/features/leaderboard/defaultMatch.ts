import type { Match } from '../../api/types/match'

/** The match the leaderboard opens on: the first live one, else the most recent. */
export function defaultLeaderboardMatch(matches: readonly Match[]): Match | null {
  return matches.find((m) => m.status === 'LIVE') ?? matches[matches.length - 1] ?? null
}
