/**
 * What a match card shows, derived from one `GET /api/matches` entry. Pure,
 * so every rule is unit-tested; only what the backend sent is shown (a side
 * that has not batted, or whose innings is over, has no score here: the list
 * carries the current innings only).
 */
import type { Match, MatchStatus } from '../../api/types/match'
import { formatOvers } from '../../lib/format'

export interface CardSide {
  id: string
  name: string
  shortName: string
  /** "42/2", or null when the list has no score for this side. */
  score: string | null
  /** "6.0 ov", "Yet to bat", or null. */
  detail: string | null
  batting: boolean
  /** True for the winner of a completed match. */
  won: boolean
}

export interface MatchCardView {
  status: MatchStatus
  /** "Live", "Upcoming" or "Result". */
  label: string
  /** "T20 · Krikbuzz Oval" */
  meta: string
  sides: CardSide[]
  /** The line under the teams: run rate, start time or result. */
  note: string
  /** The demo match's previous loop, while the current one is live. */
  previousResult: string | null
  /** The link's text: "Follow live", "View match" or "Scorecard". */
  cta: string
}

const LABEL: Record<MatchStatus, string> = { LIVE: 'Live', UPCOMING: 'Upcoming', COMPLETED: 'Result' }
const CTA: Record<MatchStatus, string> = { LIVE: 'Follow live', UPCOMING: 'View match', COMPLETED: 'Scorecard' }

export interface FormatOptions {
  now?: Date
  /** For tests; defaults to the viewer's time zone. */
  timeZone?: string
}

/** "Today, 14:30", "Tomorrow, 09:00" or "Sat 3 Jan, 14:30", in the viewer's time zone. */
export function formatStart(iso: string, { now = new Date(), timeZone }: FormatOptions = {}): string {
  const date = new Date(iso)
  const time = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone }).format(date)
  const day = (d: Date) => new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone }).format(d)
  const target = day(date)
  if (target === day(now)) return `Today, ${time}`
  if (target === day(new Date(now.getTime() + 86_400_000))) return `Tomorrow, ${time}`
  if (target === day(new Date(now.getTime() - 86_400_000))) return `Yesterday, ${time}`
  const sameYear = new Intl.DateTimeFormat('en-GB', { year: 'numeric', timeZone }).format(date) === new Intl.DateTimeFormat('en-GB', { year: 'numeric', timeZone }).format(now)
  const dayText = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: sameYear ? undefined : 'numeric', timeZone }).format(date)
  return `${dayText.replace(',', '')}, ${time}`
}

export function matchCardView(match: Match, options: FormatOptions = {}): MatchCardView {
  const scored = match.lastSeq !== null
  const live = match.status === 'LIVE'
  const completed = match.status === 'COMPLETED'
  // The demo match loops: while it is live its latest result is the previous loop's.
  const result = completed ? match.latestResult : null
  const batting = match.teams.find((team) => team.id === match.battingTeamId) ?? null

  const sides: CardSide[] = match.teams.map((team) => {
    const isBatting = scored && team.id === match.battingTeamId
    let detail: string | null = null
    if (isBatting) detail = `${formatOvers(match.legalBalls)} ov`
    else if (live && scored && match.innings === 1) detail = 'Yet to bat'
    return {
      id: team.id,
      name: team.name,
      shortName: team.shortName,
      score: isBatting ? `${match.runs}/${match.wickets}` : null,
      detail,
      batting: live && isBatting,
      won: result !== null && result.winnerTeamId === team.id,
    }
  })

  let note: string
  if (live) {
    if (!scored || match.lastSeq === 0) note = 'About to start'
    else if (batting) note = `${batting.name} batting · Innings ${match.innings} · RR ${match.runRate.toFixed(2)}`
    else note = `Innings ${match.innings} · RR ${match.runRate.toFixed(2)}`
  } else if (match.status === 'UPCOMING') {
    note = match.startsAt === null ? 'Start time to be confirmed' : `Starts ${formatStart(match.startsAt, options)}`
  } else {
    note = result?.summary ?? 'Match finished'
  }

  return {
    status: match.status,
    label: LABEL[match.status],
    meta: [match.format, match.venue].filter((part) => part !== null && part !== '').join(' · '),
    sides,
    note,
    previousResult: live && match.latestResult !== null ? `Last game: ${match.latestResult.summary}` : null,
    cta: CTA[match.status],
  }
}

export interface DashboardGroups {
  live: Match[]
  upcoming: Match[]
  completed: Match[]
}

const startTime = (match: Match) => (match.startsAt === null ? null : Date.parse(match.startsAt))

/**
 * The matches by status: live in list order, upcoming soonest first (unscheduled
 * last), completed most recent first (the list is oldest first).
 */
export function groupMatches(matches: readonly Match[]): DashboardGroups {
  const live = matches.filter((m) => m.status === 'LIVE')
  const upcoming = matches
    .filter((m) => m.status === 'UPCOMING')
    .map((m, i) => ({ m, i, t: startTime(m) }))
    .sort((a, b) => (a.t ?? Infinity) - (b.t ?? Infinity) || a.i - b.i)
    .map(({ m }) => m)
  const completed = matches
    .filter((m) => m.status === 'COMPLETED')
    .map((m, i) => ({ m, i, t: startTime(m) }))
    .sort((a, b) => (b.t ?? -Infinity) - (a.t ?? -Infinity) || b.i - a.i)
    .map(({ m }) => m)
  return { live, upcoming, completed }
}
