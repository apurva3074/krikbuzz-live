/**
 * Applying one validated ball event to a LiveMatch. Pure: the input is never
 * mutated, and an unchanged result is the same object.
 */
import type { BallEvent } from '../../../api/types/ball'
import type { Team } from '../../../api/types/match'
import { creaseAfter, type Crease } from './crease'
import { RECENT_BALL_LIMIT, type LiveMatch, type LiveScore, type SyncStatus } from './liveMatch.types'

export type ApplyOutcome =
  | { kind: 'applied' }
  /** seq <= cursor: already applied; nothing changes. */
  | { kind: 'duplicate' }
  /** seq > cursor + 1: not applied; the match is marked as having a gap. */
  | { kind: 'gap'; missingFromSeq: number }
  | { kind: 'wrong-match' }

/** Runs per six legal balls, rounded to 2 decimals; 0 before the first (the backend's formula, matches.catalog.ts). */
export function runRate(runs: number, legalBalls: number): number {
  if (legalBalls <= 0) return 0
  return Math.round(((runs * 6) / legalBalls) * 100) / 100
}

/**
 * The batting side in `innings`. With both teams known: team 1 (listed first)
 * bats in odd innings, team 2 in even ones (docs/api.md). Otherwise only the
 * previous value can be carried over, for an innings of the same parity.
 */
export function battingTeamFor(teams: readonly Team[], innings: number, previous: { innings: number | null; battingTeamId: string | null }): string | null {
  if (teams.length === 2) return teams[innings % 2 === 1 ? 0 : 1]!.id
  if (previous.innings !== null && previous.innings % 2 === innings % 2) return previous.battingTeamId
  return null
}

function withNames(names: Readonly<Record<string, string>>, ball: BallEvent): Readonly<Record<string, string>> {
  const pairs: [string, string | null][] = [
    [ball.strikerId, ball.strikerName],
    [ball.nonStrikerId, ball.nonStrikerName],
    [ball.bowlerId, ball.bowlerName],
  ]
  if (ball.playerOutId !== null) pairs.push([ball.playerOutId, ball.playerOutName])
  const updates = pairs.filter((pair): pair is [string, string] => pair[1] !== null && names[pair[0]] !== pair[1])
  return updates.length === 0 ? names : { ...names, ...Object.fromEntries(updates) }
}

/** Appends to the feed, keeping the newest RECENT_BALL_LIMIT. */
export function appendRecent(recent: readonly BallEvent[], balls: readonly BallEvent[]): readonly BallEvent[] {
  const combined = [...recent, ...balls]
  return combined.length > RECENT_BALL_LIMIT ? combined.slice(-RECENT_BALL_LIMIT) : combined
}

export function namesFrom(balls: readonly BallEvent[]): Readonly<Record<string, string>> {
  return balls.reduce<Readonly<Record<string, string>>>(withNames, {})
}

/** The second innings' target, by the simulator's rule (first innings total + 1); null when not known. */
function targetAfter(live: LiveMatch, ball: BallEvent): number | null {
  if (ball.innings !== 2) return null
  if (live.score?.innings === 2) return live.target
  // The previous ball applied here was the first innings' last: its total is final.
  if (live.score?.innings === 1) return live.score.runs + 1
  return null
}

/**
 * The engine's innings end conditions (scoring.engine.ts inningsEndsAt),
 * where the limits and target are known. A last wicket is visible without them.
 */
function endsInnings(ball: BallEvent, live: LiveMatch, target: number | null): boolean {
  const { limits } = live
  if (limits !== null && (ball.legalBallsAfter >= limits.maxLegalBalls || ball.wicketsAfter >= limits.maxWickets)) return true
  return target !== null && ball.runsAfter >= target
}

function syncAfter(cursor: number, sync: SyncStatus): SyncStatus {
  if (sync.kind === 'gap' && sync.latestSeenSeq > cursor) return { kind: 'gap', missingFromSeq: cursor + 1, latestSeenSeq: sync.latestSeenSeq }
  return { kind: 'in-sync' }
}

/**
 * Records that ball `seq` exists although it has not been applied: when it
 * is ahead of the cursor, the balls from cursor + 1 are missing (a gap).
 * The same object comes back when nothing changes.
 */
export function markSeen(live: LiveMatch, seq: number): LiveMatch {
  if (seq <= live.cursor) return live
  const latestSeenSeq = Math.max(seq, live.sync.kind === 'gap' ? live.sync.latestSeenSeq : 0)
  if (live.sync.kind === 'gap' && live.sync.latestSeenSeq === latestSeenSeq) return live
  return { ...live, sync: { kind: 'gap', missingFromSeq: live.cursor + 1, latestSeenSeq } }
}

export function applyBall(live: LiveMatch, ball: BallEvent): { live: LiveMatch; outcome: ApplyOutcome } {
  if (ball.matchId !== live.match.id) return { live, outcome: { kind: 'wrong-match' } }
  if (ball.seq <= live.cursor) return { live, outcome: { kind: 'duplicate' } }

  const expectedSeq = live.cursor + 1
  if (ball.seq > expectedSeq) return { live: markSeen(live, ball.seq), outcome: { kind: 'gap', missingFromSeq: expectedSeq } }

  const score: LiveScore = {
    innings: ball.innings,
    runs: ball.runsAfter,
    wickets: ball.wicketsAfter,
    legalBalls: ball.legalBallsAfter,
    runRate: runRate(ball.runsAfter, ball.legalBallsAfter),
  }
  const previous = { innings: live.score?.innings ?? null, battingTeamId: live.battingTeamId }
  const target = targetAfter(live, ball)
  // After the innings' last ball the next innings' openers are not known yet.
  const crease: Crease | null = endsInnings(ball, live, target) ? null : creaseAfter(ball)
  return {
    live: {
      ...live,
      score,
      battingTeamId: battingTeamFor(live.match.teams, ball.innings, previous),
      crease,
      target,
      cursor: ball.seq,
      recentBalls: appendRecent(live.recentBalls, [ball]),
      playerNames: withNames(live.playerNames, ball),
      sync: syncAfter(ball.seq, live.sync),
    },
    outcome: { kind: 'applied' },
  }
}
