import { describe, expect, it } from 'vitest'
import { parseMatch } from '../../../api/matches.parse'
import type { BallEvent } from '../../../api/types/ball'
import {
  LAST_WICKET_SCRIPT,
  LAST_WICKET_START,
  LOOP_END_SCRIPT,
  LOOP_END_START,
  NEXT_LOOP_SCRIPT,
  NEXT_LOOP_START,
  openingBalls,
  scriptInnings,
  SECOND_INNINGS_SCRIPT,
  SECOND_INNINGS_START,
  summaryPayloadAfter,
  testPlayerName,
} from '../../../test/fixtures/innings'
import type { LiveMatch, LiveMatchAction, LiveMatchState } from './liveMatch.types'
import { initialLiveMatchState, liveMatchReducer } from './liveMatchReducer'

// Engine-verified (see test/fixtures/innings.ts). Cumulative runs after balls 1–11:
// 1, 1, 2, 6, 8, 9, 11, 12, 12, 13, 15.
const balls = openingBalls()
const ball = (seq: number) => balls[seq - 1]!

/** Hydrated from the summary after ball `seq` and the history 1..seq. */
function liveAfter(seq: number): Extract<LiveMatchState, { phase: 'live' }> {
  const state = liveMatchReducer(initialLiveMatchState, {
    type: 'hydrate',
    match: parseMatch(summaryPayloadAfter(ball(seq)), 'summary'),
    history: { since: 0, balls: balls.slice(0, seq) },
  })
  if (state.phase !== 'live') throw new Error('expected a live state')
  return state
}

function run(state: LiveMatchState, ...actions: LiveMatchAction[]): LiveMatchState {
  return actions.reduce(liveMatchReducer, state)
}

const deliver = (event: unknown): LiveMatchAction => ({ type: 'ball', event })

function live(state: LiveMatchState): LiveMatch {
  if (state.phase !== 'live') throw new Error(`expected a live state, got ${state.phase}`)
  return state.live
}

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const child of Object.values(value)) deepFreeze(child)
  }
  return value
}

describe('liveMatchReducer: before hydration', () => {
  it('starts empty', () => {
    expect(initialLiveMatchState).toEqual({ phase: 'empty' })
  })

  it('ignores balls and recoveries until hydrated', () => {
    expect(liveMatchReducer(initialLiveMatchState, deliver(ball(1)))).toBe(initialLiveMatchState)
    expect(liveMatchReducer(initialLiveMatchState, { type: 'recover', history: { since: 0, balls } })).toBe(initialLiveMatchState)
  })

  it('reports an incomplete history as a failed hydration, never as live', () => {
    const state = liveMatchReducer(initialLiveMatchState, {
      type: 'hydrate',
      match: parseMatch(summaryPayloadAfter(ball(11)), 'summary'),
      history: { since: 0, balls: balls.slice(0, 6) },
    })
    expect(state).toEqual({ phase: 'hydration-failed', error: { kind: 'history-incomplete', message: expect.any(String) } })
    expect(liveMatchReducer(state, deliver(ball(7)))).toBe(state)
  })
})

describe('liveMatchReducer: deliveries', () => {
  it('applies the next legal delivery: score from the ball, cursor, feed and crease', () => {
    const state = run(liveAfter(3), deliver(ball(4))) // a four
    expect(live(state)).toMatchObject({
      score: { innings: 1, runs: 6, wickets: 0, legalBalls: 3, runRate: 12 },
      cursor: 4,
      crease: { strikerId: 'team1-p02', nonStrikerId: 'team1-p01', bowlerId: 'team2-p11' },
      sync: { kind: 'in-sync' },
    })
    expect(live(state).recentBalls.map((b) => b.seq)).toEqual([1, 2, 3, 4])
    expect(live(state).recentBalls.at(-1)).toEqual(ball(4))
  })

  it('applies consecutive deliveries in order', () => {
    const state = run(liveAfter(1), ...balls.slice(1).map(deliver))
    expect(live(state)).toMatchObject({
      score: { innings: 1, runs: 15, wickets: 2, legalBalls: 8, runRate: 11.25 },
      cursor: 11,
      battingTeamId: 'team1',
      crease: { strikerId: 'team1-p03', nonStrikerId: 'team1-p04', bowlerId: 'team2-p10' },
    })
    expect(live(state).recentBalls).toEqual(balls)
  })

  it('ends with the same state whether balls arrive live or come from the hydration history', () => {
    const viaEvents = live(run(liveAfter(1), ...balls.slice(1).map(deliver)))
    const viaHistory = live(liveAfter(11))
    expect(viaEvents.score).toEqual(viaHistory.score)
    expect(viaEvents.crease).toEqual(viaHistory.crease)
    expect(viaEvents.recentBalls).toEqual(viaHistory.recentBalls)
    expect(viaEvents.playerNames).toEqual(viaHistory.playerNames)
  })

  it('a wide adds runs but no legal ball, and keeps strike and the bowler', () => {
    const before = live(liveAfter(2))
    const after = live(run(liveAfter(2), deliver(ball(3))))
    expect(after.score).toMatchObject({ runs: before.score!.runs + 1, legalBalls: before.score!.legalBalls })
    expect(after.crease).toEqual(before.crease)
  })

  it('a no-ball with a run taken adds two runs, no legal ball, and rotates strike', () => {
    const after = live(run(liveAfter(4), deliver(ball(5))))
    expect(after.score).toMatchObject({ runs: 8, legalBalls: 3 })
    expect(after.crease).toMatchObject({ strikerId: 'team1-p01', nonStrikerId: 'team1-p02' })
  })

  it('a leg bye counts as a legal ball and rotates strike', () => {
    const after = live(run(liveAfter(5), deliver(ball(6))))
    expect(after.score).toMatchObject({ runs: 9, legalBalls: 4 })
    expect(after.crease).toMatchObject({ strikerId: 'team1-p02', nonStrikerId: 'team1-p01' })
  })

  it('a bye that ends the over: strike for the next over and no current bowler', () => {
    const after = live(run(liveAfter(7), deliver(ball(8))))
    expect(after.score).toMatchObject({ runs: 12, legalBalls: 6, runRate: 12 })
    expect(after.crease).toEqual({ strikerId: 'team1-p02', nonStrikerId: 'team1-p01', bowlerId: null })
  })

  it('a wicket adds to the wickets and brings the next batter in on strike', () => {
    const after = live(run(liveAfter(8), deliver(ball(9))))
    expect(after.score).toMatchObject({ runs: 12, wickets: 1, legalBalls: 7 })
    expect(after.crease).toEqual({ strikerId: 'team1-p03', nonStrikerId: 'team1-p01', bowlerId: 'team2-p10' })
  })

  it("the incoming batter's name is unknown until an event names them", () => {
    const afterWicket = live(run(liveAfter(8), deliver(ball(9))))
    expect(afterWicket.playerNames['team1-p03']).toBeUndefined()
    const afterNext = live(run(afterWicketState(), deliver(ball(10))))
    expect(afterNext.playerNames['team1-p03']).toBe(testPlayerName('team1-p03'))
  })

  it('a run-out of the non-striker after a run replaces them where they were run out', () => {
    const after = live(run(liveAfter(9), deliver(ball(10))))
    expect(after.score).toMatchObject({ runs: 13, wickets: 2, legalBalls: 8 })
    expect(after.crease).toEqual({ strikerId: 'team1-p04', nonStrikerId: 'team1-p03', bowlerId: 'team2-p10' })
    expect(after.playerNames['team1-p01']).toBe(testPlayerName('team1-p01'))
  })

  it("follows the backend's positions on the next ball rather than its own prediction", () => {
    // Predicted after ball 1: p02 on strike. The backend is authoritative; whatever
    // positions its next event carries, the next prediction starts from them.
    const reported: BallEvent = { ...ball(2), strikerId: 'team1-p01', nonStrikerId: 'team1-p02', strikerName: testPlayerName('team1-p01'), nonStrikerName: testPlayerName('team1-p02') }
    const after = live(run(liveAfter(1), deliver(reported)))
    expect(after.crease).toMatchObject({ strikerId: 'team1-p01', nonStrikerId: 'team1-p02' })
  })

  it('keeps known names when an event has none', () => {
    const unnamed: BallEvent = { ...ball(2), strikerName: null, nonStrikerName: null, bowlerName: null }
    const after = live(run(liveAfter(1), deliver(unnamed)))
    expect(after.playerNames['team1-p02']).toBe(testPlayerName('team1-p02'))
  })

  it('clears a previous rejection once a delivery applies', () => {
    const rejected = run(liveAfter(1), deliver({ ...ball(2), matchId: 'other' }))
    expect(rejected).toMatchObject({ lastRejection: { kind: 'wrong-match' } })
    expect(run(rejected, deliver(ball(2)))).toMatchObject({ lastRejection: null })
  })
})

function afterWicketState() {
  return run(liveAfter(8), deliver(ball(9)))
}

describe('liveMatchReducer: innings and loop transitions', () => {
  const [lastWicket] = scriptInnings(LAST_WICKET_START, LAST_WICKET_SCRIPT)
  const [secondInningsFirst] = scriptInnings(SECOND_INNINGS_START, SECOND_INNINGS_SCRIPT)

  function liveBeforeLastWicket() {
    // The summary as of ball 69: 57/9 after 10 overs, team 1 batting.
    const summary = parseMatch(
      summaryPayloadAfter({ ...lastWicket!, seq: 69 }, { runs: 57, wickets: 9, legalBalls: 60, runRate: 5.7 }),
      'summary',
    )
    return liveMatchReducer(initialLiveMatchState, { type: 'hydrate', match: summary, history: { since: 69, balls: [] } })
  }

  it('the last wicket ends the innings: final score kept, crease unknown', () => {
    const after = live(run(liveBeforeLastWicket(), deliver(lastWicket)))
    expect(after.score).toEqual({ innings: 1, runs: 57, wickets: 10, legalBalls: 61, runRate: 5.61 })
    expect(after.crease).toBeNull()
    expect(after.battingTeamId).toBe('team1')
  })

  it('the first ball of the next innings starts its score and switches the batting side', () => {
    const after = live(run(liveBeforeLastWicket(), deliver(lastWicket), deliver(secondInningsFirst)))
    expect(after.score).toEqual({ innings: 2, runs: 3, wickets: 0, legalBalls: 1, runRate: 18 })
    expect(after.battingTeamId).toBe('team2')
    expect(after.crease).toEqual({ strikerId: 'team2-p02', nonStrikerId: 'team2-p01', bowlerId: 'team1-p11' })
    expect(after.cursor).toBe(71)
  })

  it('a new loop starts at innings 1 with team 1 batting again; seq keeps counting', () => {
    const [loopEnd] = scriptInnings(LOOP_END_START, LOOP_END_SCRIPT)
    const [nextLoopFirst] = scriptInnings(NEXT_LOOP_START, NEXT_LOOP_SCRIPT)
    const summary = parseMatch(
      summaryPayloadAfter({ ...loopEnd!, seq: 149 }, { runs: 40, wickets: 9, legalBalls: 70, runRate: 3.43 }),
      'summary',
    )
    const start = liveMatchReducer(initialLiveMatchState, { type: 'hydrate', match: summary, history: { since: 149, balls: [] } })
    expect(live(start).battingTeamId).toBe('team2')

    const afterLoopEnd = live(run(start, deliver(loopEnd)))
    expect(afterLoopEnd.score).toMatchObject({ innings: 2, runs: 41, wickets: 10, legalBalls: 70 })
    expect(afterLoopEnd.crease).toBeNull()

    const afterNextLoop = live(run(start, deliver(loopEnd), deliver(nextLoopFirst)))
    expect(afterNextLoop.score).toEqual({ innings: 1, runs: 0, wickets: 0, legalBalls: 1, runRate: 0 })
    expect(afterNextLoop.battingTeamId).toBe('team1')
    expect(afterNextLoop.cursor).toBe(151)
    expect(afterNextLoop.recentBalls.at(-1)!.loopNo).toBe(2)
  })
})

describe('liveMatchReducer: sequence handling', () => {
  it('ignores a duplicate: the very same state object comes back', () => {
    const state = liveAfter(5)
    expect(liveMatchReducer(state, deliver(ball(5)))).toBe(state)
    expect(liveMatchReducer(state, deliver(ball(1)))).toBe(state)
  })

  it('never applies a delivery twice', () => {
    const state = run(liveAfter(3), deliver(ball(4)), deliver(ball(4)), deliver(ball(4)))
    expect(live(state).score!.runs).toBe(6)
    expect(live(state).recentBalls.map((b) => b.seq)).toEqual([1, 2, 3, 4])
  })

  it('detects a gap: nothing is applied, and the missing seq is recorded', () => {
    const state = liveAfter(5)
    const next = liveMatchReducer(state, deliver(ball(8)))
    expect(live(next).sync).toEqual({ kind: 'gap', missingFromSeq: 6, latestSeenSeq: 8 })
    expect({ ...live(next), sync: state.live.sync }).toEqual(state.live)
    expect(live(next).score).toBe(state.live.score)
    expect(live(next).recentBalls).toBe(state.live.recentBalls)
  })

  it('does not apply later balls during a gap, but remembers the latest seen', () => {
    const state = run(liveAfter(5), deliver(ball(8)), deliver(ball(9)), deliver(ball(7)))
    expect(live(state)).toMatchObject({ cursor: 5, sync: { kind: 'gap', missingFromSeq: 6, latestSeenSeq: 9 } })
  })

  it('handles out-of-order arrival: the missing ball applies, the early one must still be recovered', () => {
    const state = run(liveAfter(5), deliver(ball(7)), deliver(ball(6)))
    expect(live(state)).toMatchObject({ cursor: 6, sync: { kind: 'gap', missingFromSeq: 7, latestSeenSeq: 7 } })
    expect(live(run(state, deliver(ball(7))))).toMatchObject({ cursor: 7, sync: { kind: 'in-sync' } })
  })

  it("rejects another match's ball and keeps the data", () => {
    const state = liveAfter(5)
    const next = liveMatchReducer(state, deliver({ ...ball(6), matchId: 'other-match' }))
    expect(next).toMatchObject({ phase: 'live', lastRejection: { kind: 'wrong-match', matchId: 'other-match' } })
    expect(live(next)).toBe(state.live)
  })

  it.each([
    ['null', null],
    ['a ready message', { type: 'ready', matchId: 'demo', lastSeq: 5 }],
    ['a ball with a string seq', { ...ball(6), seq: '6' }],
    ['a ball whose totals do not add up', { ...ball(6), totalRuns: 3 }],
    ['a ball without names', Object.fromEntries(Object.entries(ball(6)).filter(([key]) => key !== 'strikerName'))],
  ])('rejects invalid event data (%s) and keeps the data', (_label, event) => {
    const state = liveAfter(5)
    const next = liveMatchReducer(state, deliver(event))
    expect(next).toMatchObject({ lastRejection: { kind: 'invalid-event', reason: expect.any(String) } })
    expect(live(next)).toBe(state.live)
  })

  it('an invalid event does not advance the cursor: the next ball shows a gap', () => {
    const state = run(liveAfter(5), deliver({ ...ball(6), totalRuns: 99 }), deliver(ball(7)))
    expect(live(state)).toMatchObject({ cursor: 5, sync: { kind: 'gap', missingFromSeq: 6, latestSeenSeq: 7 } })
  })

  it('never mutates the previous state', () => {
    const state = deepFreeze(liveAfter(5))
    const snapshot = structuredClone(state)
    const actions: LiveMatchAction[] = [
      deliver(ball(6)),
      deliver(ball(9)),
      deliver({ ...ball(6), matchId: 'x' }),
      deliver(null),
      { type: 'recover', history: { since: 5, balls: balls.slice(5) } },
      { type: 'hydrate', match: parseMatch(summaryPayloadAfter(ball(11)), 'summary'), history: { since: 0, balls } },
    ]
    for (const action of actions) expect(() => liveMatchReducer(state, action)).not.toThrow()
    expect(state).toEqual(snapshot)
  })
})

describe('liveMatchReducer: recovery', () => {
  const gapState = () => run(liveAfter(5), deliver(ball(9)))

  it('fills a gap from getBallHistory(matchId, { since: cursor })', () => {
    const state = gapState()
    expect(live(state).sync).toEqual({ kind: 'gap', missingFromSeq: 6, latestSeenSeq: 9 })
    const recovered = liveMatchReducer(state, { type: 'recover', history: { since: live(state).cursor, balls: balls.slice(5) } })
    expect(recovered).toMatchObject({ lastRejection: null })
    expect(live(recovered)).toMatchObject({
      cursor: 11,
      sync: { kind: 'in-sync' },
      score: { runs: 15, wickets: 2, legalBalls: 8 },
      crease: { strikerId: 'team1-p03', nonStrikerId: 'team1-p04', bowlerId: 'team2-p10' },
    })
    expect(live(recovered)).toEqual(live(liveAfter(11)))
  })

  it('continues with live balls after recovery', () => {
    const state = run(gapState(), { type: 'recover', history: { since: 5, balls: balls.slice(5, 9) } }, deliver(ball(10)), deliver(ball(11)))
    expect(live(state)).toMatchObject({ cursor: 11, sync: { kind: 'in-sync' } })
  })

  it('stays in a gap when the recovered history does not reach the latest seen ball', () => {
    const state = run(gapState(), { type: 'recover', history: { since: 5, balls: balls.slice(5, 7) } })
    expect(live(state)).toMatchObject({ cursor: 7, sync: { kind: 'gap', missingFromSeq: 8, latestSeenSeq: 9 } })
  })

  it('skips balls it already has when the history overlaps', () => {
    const state = run(gapState(), { type: 'recover', history: { since: 2, balls: balls.slice(2) } })
    expect(live(state)).toEqual(live(liveAfter(11)))
  })

  it('rejects a history that starts after the cursor', () => {
    const state = gapState()
    const next = liveMatchReducer(state, { type: 'recover', history: { since: 7, balls: balls.slice(7) } })
    expect(next).toMatchObject({ lastRejection: { kind: 'recovery-mismatch', since: 7, cursor: 5 } })
    expect(live(next)).toBe(live(state))
  })

  it("rejects a recovery containing another match's ball, applying none of it", () => {
    const state = gapState()
    const mixed = [ball(6), { ...ball(7), matchId: 'other' }, ball(8)]
    const next = liveMatchReducer(state, { type: 'recover', history: { since: 5, balls: mixed } })
    expect(next).toMatchObject({ lastRejection: { kind: 'wrong-match', matchId: 'other' } })
    expect(live(next)).toBe(live(state))
  })

  it('an empty recovery at the cursor changes nothing', () => {
    const state = liveAfter(5)
    expect(liveMatchReducer(state, { type: 'recover', history: { since: 5, balls: [] } })).toBe(state)
  })
})
