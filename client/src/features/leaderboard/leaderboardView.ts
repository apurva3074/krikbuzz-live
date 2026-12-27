/**
 * Pure helpers for the Leaderboard page: an all-time table summed from the
 * per-match leaderboards, and the "Your place" line. Only what the server
 * sends (rank, name, points per match) is used.
 */
import type { Leaderboard, LeaderboardEntry } from '../predictions/predictions.types'
import { ordinal } from '../profile/predictionRecord'

/**
 * Every fan's points summed across the given leaderboards, highest first,
 * ranked with ties sharing a place (1, 2, 2, 4).
 */
export function allTimeEntries(boards: readonly Leaderboard[]): LeaderboardEntry[] {
  const byUser = new Map<string, { name: string; points: number }>()
  for (const board of boards) {
    for (const entry of board.entries) {
      const current = byUser.get(entry.userId)
      byUser.set(entry.userId, { name: entry.name, points: (current?.points ?? 0) + entry.points })
    }
  }
  const sorted = [...byUser.entries()].map(([userId, v]) => ({ userId, ...v })).sort((a, b) => b.points - a.points || a.name.localeCompare(b.name))
  return sorted.map((e, i) => ({ ...e, rank: i > 0 && sorted[i - 1]!.points === e.points ? rankOf(sorted, i) : i + 1 }))
}

function rankOf(sorted: readonly { points: number }[], i: number): number {
  let j = i
  while (j > 0 && sorted[j - 1]!.points === sorted[i]!.points) j--
  return j + 1
}

export interface YourPlace {
  rank: string
  points: number
  /** "7 points behind Rohan K.", "Top of the table", "Level with Rohan K. at the top" */
  gap: string
}

/** The signed-in fan's place on a table, or null when they are not on it. */
export function yourPlace(entries: readonly LeaderboardEntry[], userId: string): YourPlace | null {
  const index = entries.findIndex((e) => e.userId === userId)
  if (index === -1) return null
  const me = entries[index]!
  const ahead = [...entries.slice(0, index)].reverse().find((e) => e.points > me.points)
  const level = entries.find((e) => e.userId !== userId && e.points === me.points)
  let gap: string
  if (ahead) {
    const behind = ahead.points - me.points
    gap = `${behind} ${behind === 1 ? 'point' : 'points'} behind ${ahead.name}${ahead.rank > 1 ? ` in ${ordinal(ahead.rank)}` : ''}.`
  } else if (level) gap = `Level with ${level.name} at the top.`
  else gap = entries.length > 1 ? 'Top of the table.' : 'The only fan on the table so far.'
  return { rank: ordinal(me.rank), points: me.points, gap }
}
