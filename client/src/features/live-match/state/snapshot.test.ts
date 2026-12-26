import { describe, expect, it } from 'vitest'
import { parseMatch } from '../../../api/matches.parse'
import {
  dotBallScript,
  LAST_WICKET_SCRIPT,
  LAST_WICKET_START,
  openingBalls,
  scriptInnings,
  SECOND_INNINGS_SCRIPT,
  SECOND_INNINGS_START,
  summaryPayloadAfter,
} from '../../../test/fixtures/innings'
import { READY_AFTER_OPENING_OVER, readyMessage, resumedMessage } from '../../../test/fixtures/live'
import type { LiveMatch, LiveMatchAction, LiveMatchState } from './liveMatch.types'
import { initialLiveMatchState, liveMatchReducer } from './liveMatchReducer'
import { summaryFromSnapshot } from './snapshot'

const balls = openingBalls()
const ball = (seq: number) => balls[seq - 1]!
const run = (state: LiveMatchState, ...actions: LiveMatchAction[]) => actions.reduce(liveMatchReducer, state)
const live = (state: LiveMatchState): LiveMatch => {
  if (state.phase !== 'live') throw new Error(`expected live, got ${state.phase}`)
  return state.live
}

function hydratedAt(seq: number): LiveMatchState {
  return liveMatchReducer(initialLiveMatchState, {
    type: 'hydrate',
    match: parseMatch(summaryPayloadAfter(ball(seq)), 'summary'),
    history: { since: 0, balls: balls.slice(0, seq) },
  })
}

describe('summaryFromSnapshot', () => {
  const stale = parseMatch(summaryPayloadAfter(ball(2)), 'summary')

  it("replaces the summary's score and status with the snapshot's", () => {
    const summary = summaryFromSnapshot(stale, READY_AFTER_OPENING_OVER)
    expect(summary).toMatchObject({ id: 'demo', status: 'LIVE', innings: 1, runs: 12, wickets: 0, legalBalls: 6, runRate: 12, lastSeq: 8, battingTeamId: 'team1' })
    expect(parseMatch(summary, 'summary')).toEqual(summary) // still a valid summary
  })

  it('sets the batting side for the snapshot innings', () => {
    const ready = readyMessage({ lastSeq: 70, state: { innings: 2, target: 58, strikerId: 'team2-p01', nonStrikerId: 'team2-p02', previousBowlerId: 'team1-p10' } })
    const summary = summaryFromSnapshot(stale, ready)
    expect(summary.battingTeamId).toBe('team2')
    expect(summary.teams.map((team) => team.batting)).toEqual([false, true])
  })
})

describe('liveMatchReducer: snapshot (ready)', () => {
  it('at the cursor, takes the score, crease, limits and target from the snapshot', () => {
    const state = run(hydratedAt(8), { type: 'snapshot', ready: READY_AFTER_OPENING_OVER })
    expect(live(state)).toMatchObject({
      score: { innings: 1, runs: 12, wickets: 0, legalBalls: 6, runRate: 12 },
      crease: { strikerId: 'team1-p02', nonStrikerId: 'team1-p01', bowlerId: null },
      limits: { maxLegalBalls: 120, maxWickets: 10 },
      target: null,
      cursor: 8,
    })
    expect(live(state).recentBalls).toEqual(balls.slice(0, 8))
  })

  it('names the next innings\u2019 openers, which no ball has named yet', () => {
    const [lastWicket] = scriptInnings(LAST_WICKET_START, LAST_WICKET_SCRIPT)
    const before = liveMatchReducer(initialLiveMatchState, {
      type: 'hydrate',
      match: parseMatch(summaryPayloadAfter({ ...lastWicket!, seq: 69 }, { runs: 57, wickets: 9, legalBalls: 60, runRate: 5.7 }), 'summary'),
      history: { since: 69, balls: [] },
    })
    const afterWicket = run(before, { type: 'ball', event: lastWicket })
    expect(live(afterWicket).crease).toBeNull()
    const ready = readyMessage({ lastSeq: 70, state: { innings: 2, target: 58, strikerId: 'team2-p01', nonStrikerId: 'team2-p02', previousBowlerId: null } })
    const afterSnapshot = live(run(afterWicket, { type: 'snapshot', ready }))
    expect(afterSnapshot).toMatchObject({
      score: { innings: 2, runs: 0, wickets: 0, legalBalls: 0 },
      battingTeamId: 'team2',
      crease: { strikerId: 'team2-p01', nonStrikerId: 'team2-p02', bowlerId: null },
      target: 58,
    })
  })

  it('takes the match status from the snapshot', () => {
    const ready = readyMessage({ ...READY_AFTER_OPENING_OVER, lastSeq: 8, state: READY_AFTER_OPENING_OVER.state, match: { status: 'COMPLETED' } })
    expect(live(run(hydratedAt(8), { type: 'snapshot', ready })).match.status).toBe('COMPLETED')
  })

  it('is rejected at any other seq, keeping the data', () => {
    const state = hydratedAt(7)
    const next = run(state, { type: 'snapshot', ready: READY_AFTER_OPENING_OVER })
    expect(next).toMatchObject({ lastRejection: { kind: 'snapshot-mismatch', lastSeq: 8, cursor: 7 } })
    expect(live(next)).toBe(live(state))
  })

  it("is rejected for another match", () => {
    const next = run(hydratedAt(8), { type: 'snapshot', ready: { ...READY_AFTER_OPENING_OVER, matchId: 'other' } })
    expect(next).toMatchObject({ lastRejection: { kind: 'wrong-match', matchId: 'other' } })
  })

  it('is ignored before hydration', () => {
    expect(liveMatchReducer(initialLiveMatchState, { type: 'snapshot', ready: READY_AFTER_OPENING_OVER })).toBe(initialLiveMatchState)
  })
})

describe('liveMatchReducer: resumed', () => {
  it('a replay that reached the cursor changes nothing', () => {
    const state = hydratedAt(8)
    expect(run(state, { type: 'resumed', resumed: resumedMessage(5, 8) })).toBe(state)
  })

  it('a replay that ended past the cursor marks the missing balls as a gap', () => {
    const next = run(hydratedAt(8), { type: 'resumed', resumed: resumedMessage(8, 11) })
    expect(live(next).sync).toEqual({ kind: 'gap', missingFromSeq: 9, latestSeenSeq: 11 })
  })

  it('does not lower an already larger latest seen seq', () => {
    const inGap = run(hydratedAt(8), { type: 'ball', event: ball(11) })
    expect(run(inGap, { type: 'resumed', resumed: resumedMessage(8, 10) })).toBe(inGap)
  })

  it("is rejected for another match", () => {
    expect(run(hydratedAt(8), { type: 'resumed', resumed: resumedMessage(8, 9, 'other') })).toMatchObject({ lastRejection: { kind: 'wrong-match' } })
  })
})

describe('liveMatchReducer: innings ends with known limits and target', () => {
  it('derives the second innings target from the first innings total', () => {
    const [lastWicket] = scriptInnings(LAST_WICKET_START, LAST_WICKET_SCRIPT)
    const [firstOfSecond] = scriptInnings(SECOND_INNINGS_START, SECOND_INNINGS_SCRIPT)
    const start = liveMatchReducer(initialLiveMatchState, {
      type: 'hydrate',
      match: parseMatch(summaryPayloadAfter({ ...lastWicket!, seq: 69 }, { runs: 57, wickets: 9, legalBalls: 60, runRate: 5.7 }), 'summary'),
      history: { since: 69, balls: [] },
    })
    const after = live(run(start, { type: 'ball', event: lastWicket }, { type: 'ball', event: firstOfSecond }))
    expect(after.target).toBe(58)
  })

  it('hydrated from a REST summary already in the second innings, the target stays unknown', () => {
    // The REST summary (innings 2, 0/0 at seq 70) has no target; no ready has named it.
    const [lastWicket] = scriptInnings(LAST_WICKET_START, LAST_WICKET_SCRIPT)
    const [firstOfSecond] = scriptInnings(SECOND_INNINGS_START, SECOND_INNINGS_SCRIPT)
    const summary = parseMatch(
      summaryPayloadAfter({ ...firstOfSecond!, seq: 70, runsAfter: 0, wicketsAfter: 0, legalBallsAfter: 0 }),
      'summary',
    )
    const state = run(
      liveMatchReducer(initialLiveMatchState, { type: 'hydrate', match: summary, history: { since: 69, balls: [lastWicket!] } }),
      { type: 'ball', event: firstOfSecond },
    )
    expect(live(state)).toMatchObject({ target: null, score: { innings: 2, runs: 3 } })
  })

  it('the last legal ball of the innings leaves the crease unknown once the limits are known', () => {
    const innings = scriptInnings(
      { matchId: 'demo', loopNo: 1, innings: 1, firstSeq: 1, runs: 0, wickets: 0, legalBalls: 0 },
      dotBallScript(120, ['team1-p01', 'team1-p02'], ['team2-p11', 'team2-p10']),
    )
    const at118 = liveMatchReducer(initialLiveMatchState, {
      type: 'hydrate',
      match: parseMatch(summaryPayloadAfter(innings[117]!), 'summary'),
      history: { since: 117, balls: [innings[117]!] },
    })
    // ready at 118: 0/0 after 19.4 overs, the over of team2-p10 in progress.
    const ready = readyMessage({ lastSeq: 118, state: { legalBalls: 118, strikerId: innings[118]!.strikerId, nonStrikerId: innings[118]!.nonStrikerId, currentBowlerId: 'team2-p10', previousBowlerId: 'team2-p11' } })
    const withLimits = run(at118, { type: 'snapshot', ready })
    expect(live(run(withLimits, { type: 'ball', event: innings[118] })).crease).not.toBeNull()
    expect(live(run(withLimits, { type: 'ball', event: innings[118] }, { type: 'ball', event: innings[119] })).crease).toBeNull()
  })

  it('reaching the target leaves the crease unknown', () => {
    // First innings total 2, so the target is 3; the first ball of the chase is a three.
    const [three] = scriptInnings({ ...SECOND_INNINGS_START, firstSeq: 41 }, SECOND_INNINGS_SCRIPT)
    const ready = readyMessage({ lastSeq: 40, state: { innings: 2, target: 3, strikerId: 'team2-p01', nonStrikerId: 'team2-p02' } })
    const summary = summaryFromSnapshot(parseMatch(summaryPayloadAfter({ ...three!, seq: 40, runsAfter: 0, legalBallsAfter: 0, wicketsAfter: 0 }), 'summary'), ready)
    const start = run(liveMatchReducer(initialLiveMatchState, { type: 'hydrate', match: summary, history: { since: 40, balls: [] } }), { type: 'snapshot', ready })
    const after = live(run(start, { type: 'ball', event: three }))
    expect(after.score).toMatchObject({ innings: 2, runs: 3 })
    expect(after.crease).toBeNull()
  })
})
