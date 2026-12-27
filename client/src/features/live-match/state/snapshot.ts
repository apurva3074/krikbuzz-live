/**
 * Integrating the WebSocket's `ready` and `resumed` messages with the live
 * state. Pure; an unchanged result is the same object.
 */
import type { Match } from '../../../api/types/match'
import type { ReadyMessage, ResumedMessage } from '../live/protocol'
import { battingTeamFor, runRate } from './applyBall'
import type { LiveMatch } from './liveMatch.types'

/**
 * The match summary to hydrate from, with its score and status replaced by
 * the `ready` snapshot's (which is newer and as authoritative: both are the
 * persisted MatchState). Identity and teams stay the summary's.
 */
export function summaryFromSnapshot(match: Match, ready: ReadyMessage): Match {
  const { state } = ready
  const battingTeamId = battingTeamFor(match.teams, state.innings, { innings: match.innings, battingTeamId: match.battingTeamId })
  return {
    id: match.id,
    name: ready.match.name,
    status: ready.match.status,
    venue: match.venue,
    format: match.format,
    startsAt: match.startsAt,
    latestResult: match.latestResult,
    teams: match.teams.map((team) => ({ ...team, batting: team.id === battingTeamId })),
    battingTeamId,
    innings: state.innings,
    runs: state.runs,
    wickets: state.wickets,
    legalBalls: state.legalBalls,
    runRate: runRate(state.runs, state.legalBalls),
    lastSeq: ready.lastSeq,
  }
}

export type SnapshotOutcome = { kind: 'applied' } | { kind: 'wrong-match' } | { kind: 'mismatch' }

/**
 * Applies a `ready` snapshot taken at exactly the cursor: score, status,
 * the crease for the next delivery, limits and target all come from it.
 * At any other seq it is not applied (the caller re-hydrates instead).
 */
export function applySnapshot(live: LiveMatch, ready: ReadyMessage): { live: LiveMatch; outcome: SnapshotOutcome } {
  if (ready.matchId !== live.match.id) return { live, outcome: { kind: 'wrong-match' } }
  if (ready.lastSeq !== live.cursor) return { live, outcome: { kind: 'mismatch' } }
  const { state } = ready
  return {
    live: {
      ...live,
      match: { ...live.match, name: ready.match.name, status: ready.match.status },
      score: { innings: state.innings, runs: state.runs, wickets: state.wickets, legalBalls: state.legalBalls, runRate: runRate(state.runs, state.legalBalls) },
      battingTeamId: battingTeamFor(live.match.teams, state.innings, { innings: live.score?.innings ?? null, battingTeamId: live.battingTeamId }),
      crease: { strikerId: state.strikerId, nonStrikerId: state.nonStrikerId, bowlerId: state.currentBowlerId },
      limits: { maxLegalBalls: ready.config.maxLegalBalls, maxWickets: ready.config.maxWickets },
      target: state.target,
    },
    outcome: { kind: 'applied' },
  }
}

/** A replay that ended past the cursor leaves balls missing: marked as a gap. */
export function applyResumed(live: LiveMatch, resumed: ResumedMessage): { live: LiveMatch; outcome: { kind: 'applied' | 'wrong-match' } } {
  if (resumed.matchId !== live.match.id) return { live, outcome: { kind: 'wrong-match' } }
  const seen = resumed.replayedThroughSeq
  if (seen <= live.cursor) return { live, outcome: { kind: 'applied' } }
  if (live.sync.kind === 'gap' && live.sync.latestSeenSeq >= seen) return { live, outcome: { kind: 'applied' } }
  return { live: { ...live, sync: { kind: 'gap', missingFromSeq: live.cursor + 1, latestSeenSeq: seen } }, outcome: { kind: 'applied' } }
}
