/**
 * Test-only builders for backend match payloads, shaped exactly like the
 * backend's responses (docs/api.md). Never imported by application code.
 */
import type { BallEvent } from '../../api/types/ball'

/** A `GET /api/matches` entry as in docs/api.md (the demo match, team 1 batting). */
export function matchPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'demo',
    name: 'Krikbuzz Live Demo Match',
    status: 'LIVE',
    venue: 'Krikbuzz Oval',
    format: 'T20',
    startsAt: null,
    latestResult: null,
    teams: [
      { id: 'team1', name: 'Coastal Comets', shortName: 'COM', batting: true },
      { id: 'team2', name: 'Highland Hawks', shortName: 'HAW', batting: false },
    ],
    battingTeamId: 'team1',
    innings: 1,
    runs: 42,
    wickets: 2,
    legalBalls: 36,
    runRate: 7,
    lastSeq: 39,
    ...overrides,
  }
}

/** A match without a MatchState row: every score field null. */
export function unscoredMatchPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return matchPayload({
    id: 'upcoming',
    status: 'UPCOMING',
    teams: [
      { id: 'team1', name: 'Coastal Comets', shortName: 'COM', batting: false },
      { id: 'team2', name: 'Highland Hawks', shortName: 'HAW', batting: false },
    ],
    battingTeamId: null,
    innings: null,
    runs: null,
    wickets: null,
    legalBalls: null,
    runRate: null,
    lastSeq: null,
    ...overrides,
  })
}

/**
 * A valid `ball` event. By default it is a legal single in a history where
 * every earlier ball was also a legal single, so seq = legal balls so far.
 * Overrides must keep the event consistent.
 */
export function ballPayload(seq: number, overrides: Partial<BallEvent> = {}): BallEvent {
  return {
    type: 'ball',
    matchId: 'demo',
    seq,
    loopNo: 1,
    innings: 1,
    over: Math.floor((seq - 1) / 6),
    ballInOver: ((seq - 1) % 6) + 1,
    strikerId: 'team1-p01',
    nonStrikerId: 'team1-p02',
    bowlerId: 'team2-p11',
    runsBat: 1,
    widePenalty: 0,
    wideCompletedRuns: 0,
    noBallPenalty: 0,
    byeRuns: 0,
    legByeRuns: 0,
    extraRuns: 0,
    totalRuns: 1,
    extraType: null,
    isLegal: true,
    isWicket: false,
    wicketType: null,
    playerOutId: null,
    nextBatterId: null,
    strikerName: 'Striker One',
    nonStrikerName: 'Partner Two',
    bowlerName: 'Bowler Eleven',
    playerOutName: null,
    runsAfter: seq,
    wicketsAfter: 0,
    legalBallsAfter: seq,
    ...overrides,
  }
}

/** Balls since+1 … since+count. */
export function ballRange(since: number, count: number): BallEvent[] {
  return Array.from({ length: count }, (_, i) => ballPayload(since + 1 + i))
}
