/**
 * Building the initial LiveMatch from a match summary (GET /api/matches) and
 * a ball history (GET /api/matches/:id/balls?since=S).
 *
 * The summary's score is authoritative as of its `lastSeq`. History balls up
 * to that seq only fill the feed and the name cache: they are never added
 * to the score. Balls after it (the history request ran later than the
 * summary request) are newer deliveries and are applied like live events.
 */
import type { Match } from '../../../api/types/match'
import { appendRecent, applyBall, namesFrom } from './applyBall'
import { creaseAfter } from './crease'
import type { BallHistory, HydrationError, LiveMatch, LiveScore } from './liveMatch.types'

export type HydrationResult = { ok: true; live: LiveMatch } | { ok: false; error: HydrationError }

const failure = (kind: HydrationError['kind'], message: string): HydrationResult => ({ ok: false, error: { kind, message } })

export function hydrateLiveMatch(match: Match, history: BallHistory): HydrationResult {
  const { since, balls } = history
  if (!Number.isInteger(since) || since < 0) return failure('invalid-history', `since must be a non-negative integer, got ${since}`)
  for (const [i, ball] of balls.entries()) {
    if (ball.matchId !== match.id) {
      return failure('invalid-history', `ball ${ball.seq} belongs to match ${JSON.stringify(ball.matchId)}, not ${JSON.stringify(match.id)}`)
    }
    if (ball.seq !== since + 1 + i) return failure('invalid-history', `expected ball ${since + 1 + i} at position ${i}, got ${ball.seq}`)
  }

  // A match without a score has no persisted ball yet: its cursor is 0.
  const snapshotSeq = match.lastSeq ?? 0
  if (since > snapshotSeq) {
    return failure('history-does-not-connect', `history starts after ball ${since}, but the summary is as of ball ${snapshotSeq}`)
  }
  const coveredThrough = since + balls.length
  if (coveredThrough < snapshotSeq) {
    return failure('history-incomplete', `history reaches ball ${coveredThrough}, but the summary is as of ball ${snapshotSeq}`)
  }

  const known = balls.slice(0, snapshotSeq - since)
  const newer = balls.slice(snapshotSeq - since)

  const score: LiveScore | null =
    match.lastSeq === null
      ? null
      : { innings: match.innings, runs: match.runs, wickets: match.wickets, legalBalls: match.legalBalls, runRate: match.runRate }

  // Positions after the snapshot's ball, unless the summary has already
  // moved on from that ball's innings (a finished innings is replaced by
  // the next one's opening state, whose batters no ball has named yet).
  const last = known.at(-1)
  const sameInningsAsLast =
    last !== undefined &&
    score !== null &&
    score.innings === last.innings &&
    score.runs === last.runsAfter &&
    score.wickets === last.wicketsAfter &&
    score.legalBalls === last.legalBallsAfter

  let live: LiveMatch = {
    match: { id: match.id, name: match.name, status: match.status, teams: [...match.teams] },
    score,
    battingTeamId: match.battingTeamId,
    crease: sameInningsAsLast ? creaseAfter(last) : null,
    limits: null,
    target: null,
    cursor: snapshotSeq,
    recentBalls: appendRecent([], known),
    playerNames: namesFrom(known),
    sync: { kind: 'in-sync' },
  }
  // Contiguous after the cursor (checked above), so every one applies.
  for (const ball of newer) live = applyBall(live, ball).live

  return { ok: true, live }
}
