import type { Match } from '../../api/types/match'
import type { Leaderboard, Prediction } from '../predictions/predictions.types'

/** Points for a prediction in the right range, and for the range next to it (predictions.scoring.ts). */
export const CORRECT_POINTS = 10
export const NEIGHBOUR_POINTS = 3

export interface MatchRecord {
  matchId: string
  matchName: string
  /** "Coastal Comets v Highland Hawks", or the match name without teams. */
  teams: string
  status: Match['status']
  format: Match['format']
  startsAt: string | null
  predictions: number
  /** Settled with the right range. */
  correct: number
  /** Settled with the range next to it. */
  neighbour: number
  settled: number
  pending: number
  points: number
  /** "2nd of 31" on the match's leaderboard, or null when unknown or not on it. */
  rank: string | null
}

/** 1st, 2nd, 3rd, 4th … 11th, 12th, 13th … 21st. */
export function ordinal(n: number): string {
  const teen = n % 100 >= 11 && n % 100 <= 13
  const suffix = teen ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[n % 10] ?? 'th'
  return `${n}${suffix}`
}

/** The user's place on a leaderboard: "2nd of 31". */
export function rankText(board: Leaderboard | null, userId: string): string | null {
  const entry = board?.entries.find((e) => e.userId === userId)
  return board && entry ? `${ordinal(entry.rank)} of ${board.entries.length}` : null
}

/** One match's line of the profile's record, from the user's predictions for it. */
export function matchRecord(
  match: Pick<Match, 'id' | 'name' | 'teams' | 'status' | 'format' | 'startsAt'>,
  predictions: readonly Prediction[],
  rank: string | null = null,
): MatchRecord {
  const settled = predictions.filter((p) => p.status === 'SETTLED')
  return {
    matchId: match.id,
    matchName: match.name,
    teams: match.teams.map((t) => t.name).join(' v ') || match.name,
    status: match.status,
    format: match.format,
    startsAt: match.startsAt,
    predictions: predictions.length,
    correct: settled.filter((p) => p.points === CORRECT_POINTS).length,
    neighbour: settled.filter((p) => p.points === NEIGHBOUR_POINTS).length,
    settled: settled.length,
    pending: predictions.filter((p) => p.status === 'PENDING').length,
    points: predictions.reduce((sum, p) => sum + p.points, 0),
    rank,
  }
}

export interface Totals {
  predictions: number
  correct: number
  neighbour: number
  settled: number
  pending: number
  points: number
  /** Share of settled calls in the right range, 0–100; null before any settled. */
  accuracy: number | null
}

export function totals(records: readonly MatchRecord[]): Totals {
  const sum = (key: 'predictions' | 'correct' | 'neighbour' | 'settled' | 'pending' | 'points') => records.reduce((n, r) => n + r[key], 0)
  const settled = sum('settled')
  const correct = sum('correct')
  return {
    predictions: sum('predictions'),
    correct,
    neighbour: sum('neighbour'),
    settled,
    pending: sum('pending'),
    points: sum('points'),
    accuracy: settled === 0 ? null : Math.round((correct / settled) * 100),
  }
}

export type CallOutcome = 'Pending' | 'Right' | 'Next to it' | 'Missed' | 'Void'

export interface RecentCall {
  id: string
  matchId: string
  teams: string
  /** One-based, as shown. */
  over: number
  /** "6–10" */
  range: string
  outcome: CallOutcome
  /** "It went for 13.", "Waiting for the over to finish.", "The over wasn’t finished." */
  detail: string
  /** "+10", "+3", "0", or "–" when it scored nothing yet (pending or void). */
  pointsText: string
}

/** A bucket as shown: "6-10" → "6–10". */
export const rangeLabel = (bucket: string) => bucket.replace('-', '–')

function outcome(p: Prediction): CallOutcome {
  if (p.status === 'PENDING') return 'Pending'
  if (p.status === 'VOID') return 'Void'
  return p.points === CORRECT_POINTS ? 'Right' : p.points === NEIGHBOUR_POINTS ? 'Next to it' : 'Missed'
}

/** The user's latest calls across matches, newest first. */
export function recentCalls(byMatch: readonly { teams: string; predictions: readonly Prediction[] }[], limit = 6): RecentCall[] {
  return byMatch
    .flatMap(({ teams, predictions }) => predictions.map((p) => ({ p, teams })))
    .sort((a, b) => Date.parse(b.p.createdAt) - Date.parse(a.p.createdAt))
    .slice(0, limit)
    .map(({ p, teams }) => {
      const result = outcome(p)
      const runs = p.actualRuns
      return {
        id: p.id,
        matchId: p.matchId,
        teams,
        over: p.over + 1,
        range: rangeLabel(p.bucket),
        outcome: result,
        detail:
          result === 'Pending' ? 'Waiting for the over to finish.' : result === 'Void' ? 'The over wasn’t finished.' : runs === null ? 'Settled.' : `It went for ${runs}.`,
        pointsText: result === 'Pending' || result === 'Void' ? '–' : p.points > 0 ? `+${p.points}` : '0',
      }
    })
}

/** "Today", "Yesterday", "Fri" within the week, else "3 Jan". */
export function matchDay(iso: string | null, now: Date = new Date()): string {
  if (iso === null) return '–'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '–'
  const startOf = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  const days = Math.round((startOf(now) - startOf(date)) / 86_400_000)
  if (days === 0) return 'Today'
  if (days === 1) return 'Yesterday'
  if (days === -1) return 'Tomorrow'
  if (days > 1 && days < 7) return new Intl.DateTimeFormat('en-GB', { weekday: 'short' }).format(date)
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' }).format(date)
}
