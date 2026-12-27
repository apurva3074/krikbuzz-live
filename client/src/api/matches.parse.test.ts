import { describe, expect, it } from 'vitest'
import { ballPayload, ballRange, matchPayload, unscoredMatchPayload } from '../test/fixtures/matches'
import { parseBallEvent, parseBallHistoryResponse, parseMatchListResponse } from './matches.parse'
import { ResponseValidationError } from './validate'

function without(record: Record<string, unknown>, key: string): Record<string, unknown> {
  const copy = { ...record }
  delete copy[key]
  return copy
}

function expectInvalid(run: () => unknown, path: string) {
  try {
    run()
  } catch (error) {
    expect(error).toBeInstanceOf(ResponseValidationError)
    expect((error as ResponseValidationError).path).toBe(path)
    return
  }
  throw new Error(`expected a validation error at ${path}`)
}

describe('parseMatchListResponse', () => {
  it('parses a scored match with its teams and batting side', () => {
    const [match] = parseMatchListResponse({ matches: [matchPayload()] })
    expect(match).toEqual({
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
    })
  })

  it('parses team 2 batting in an even innings', () => {
    const [match] = parseMatchListResponse({
      matches: [
        matchPayload({
          innings: 2,
          teams: [
            { id: 'team1', name: 'Coastal Comets', shortName: 'COM', batting: false },
            { id: 'team2', name: 'Highland Hawks', shortName: 'HAW', batting: true },
          ],
          battingTeamId: 'team2',
        }),
      ],
    })
    expect(match!.battingTeamId).toBe('team2')
    expect(match!.teams.map((team) => team.batting)).toEqual([false, true])
  })

  it('keeps a match without a score as all-null score fields', () => {
    const [match] = parseMatchListResponse({ matches: [unscoredMatchPayload()] })
    expect(match).toMatchObject({ status: 'UPCOMING', battingTeamId: null, innings: null, runs: null, runRate: null, lastSeq: null })
  })

  it('accepts a match without teams, and a scored match whose batting side has no team', () => {
    const matches = parseMatchListResponse({
      matches: [
        unscoredMatchPayload({ id: 'a', teams: [] }),
        matchPayload({ id: 'b', teams: [{ id: 'team2', name: 'Highland Hawks', shortName: 'HAW', batting: false }], battingTeamId: null }),
      ],
    })
    expect(matches[0]!.teams).toEqual([])
    expect(matches[1]).toMatchObject({ battingTeamId: null, lastSeq: 39 })
  })

  it('parses the venue, format, start time and latest result', () => {
    const [won, tied] = parseMatchListResponse({
      matches: [
        unscoredMatchPayload({
          status: 'COMPLETED',
          venue: null,
          format: 'ODI',
          startsAt: '2026-12-20T09:30:00.000Z',
          latestResult: { loopNo: 1, resultType: 'WON_BY_RUNS', winnerTeamId: 'team1', margin: 12, summary: 'Coastal Comets won by 12 runs' },
        }),
        matchPayload({
          id: 'tie',
          latestResult: {
            loopNo: 3,
            resultType: 'TIE',
            winnerTeamId: null,
            margin: null,
            summary: 'Match tied',
            team1: { runs: 150, wickets: 8, legalBalls: 120 },
            team2: { runs: 150, wickets: 7, legalBalls: 120 },
          },
        }),
      ],
    })
    expect(won).toMatchObject({
      venue: null,
      format: 'ODI',
      startsAt: '2026-12-20T09:30:00.000Z',
      latestResult: { loopNo: 1, resultType: 'WON_BY_RUNS', winnerTeamId: 'team1', margin: 12, summary: 'Coastal Comets won by 12 runs' },
    })
    expect(won!.latestResult!.totals).toBeNull()
    expect(tied!.latestResult).toEqual({
      loopNo: 3,
      resultType: 'TIE',
      winnerTeamId: null,
      margin: null,
      summary: 'Match tied',
      totals: { team1: { runs: 150, wickets: 8, legalBalls: 120 }, team2: { runs: 150, wickets: 7, legalBalls: 120 } },
    })
  })

  it('rejects an unknown format, a bad start time and an inconsistent result', () => {
    const result = { loopNo: 1, resultType: 'WON_BY_RUNS', winnerTeamId: 'team1', margin: 12, summary: 'Coastal Comets won by 12 runs' }
    expectInvalid(() => parseMatchListResponse({ matches: [matchPayload({ format: 'T10' })] }), 'response.matches[0].format')
    expectInvalid(() => parseMatchListResponse({ matches: [matchPayload({ startsAt: 'soon' })] }), 'response.matches[0].startsAt')
    expectInvalid(() => parseMatchListResponse({ matches: [without(matchPayload(), 'latestResult')] }), 'response.matches[0].latestResult')
    expectInvalid(
      () => parseMatchListResponse({ matches: [matchPayload({ latestResult: { ...result, resultType: 'TIE' } })] }),
      'response.matches[0].latestResult',
    )
    expectInvalid(
      () => parseMatchListResponse({ matches: [matchPayload({ latestResult: { ...result, margin: null } })] }),
      'response.matches[0].latestResult',
    )
    expectInvalid(
      () => parseMatchListResponse({ matches: [matchPayload({ latestResult: { ...result, winnerTeamId: 'team9' } })] }),
      'response.matches[0].latestResult.winnerTeamId',
    )
  })

  it('accepts an empty list', () => {
    expect(parseMatchListResponse({ matches: [] })).toEqual([])
  })

  it('ignores unknown properties instead of copying them', () => {
    const [match] = parseMatchListResponse({ matches: [matchPayload({ extra: 1 })], other: true })
    expect(match).not.toHaveProperty('extra')
  })

  it.each([
    ['a non-object body', [], 'response'],
    ['a missing matches array', {}, 'response.matches'],
    ['matches that is not an array', { matches: null }, 'response.matches'],
    ['a match that is not an object', { matches: [null] }, 'response.matches[0]'],
  ])('rejects %s', (_label, data, path) => {
    expectInvalid(() => parseMatchListResponse(data), path)
  })

  it.each([
    ['a missing id', without(matchPayload(), 'id'), 'response.matches[0].id'],
    ['an empty id', matchPayload({ id: '' }), 'response.matches[0].id'],
    ['a numeric name', matchPayload({ name: 5 }), 'response.matches[0].name'],
    ['an unknown status', matchPayload({ status: 'ABANDONED' }), 'response.matches[0].status'],
    ['a missing teams array', without(matchPayload(), 'teams'), 'response.matches[0].teams'],
    ['three teams', matchPayload({ teams: [...(matchPayload().teams as unknown[]), { id: 'x', name: 'X', shortName: 'X', batting: false }] }), 'response.matches[0].teams'],
    ['a team without shortName', matchPayload({ teams: [{ id: 'team1', name: 'Coastal Comets', batting: true }] }), 'response.matches[0].teams[0].shortName'],
    ['a team with a string batting flag', matchPayload({ teams: [{ id: 'team1', name: 'C', shortName: 'C', batting: 'yes' }] }), 'response.matches[0].teams[0].batting'],
    ['a team listed twice', matchPayload({ teams: [{ id: 'team1', name: 'C', shortName: 'C', batting: true }, { id: 'team1', name: 'C', shortName: 'C', batting: false }] }), 'response.matches[0].teams'],
    ['a missing battingTeamId', without(matchPayload(), 'battingTeamId'), 'response.matches[0].battingTeamId'],
    ['a battingTeamId that is not the batting side', matchPayload({ battingTeamId: 'team2' }), 'response.matches[0].battingTeamId'],
    ['two batting sides', matchPayload({ teams: [{ id: 'a', name: 'A', shortName: 'A', batting: true }, { id: 'b', name: 'B', shortName: 'B', batting: true }] }), 'response.matches[0].teams'],
    ['a batting side without a score', unscoredMatchPayload({ teams: [{ id: 'team1', name: 'C', shortName: 'C', batting: true }], battingTeamId: 'team1' }), 'response.matches[0].teams'],
    ['a missing score field', without(matchPayload(), 'runRate'), 'response.matches[0].runRate'],
    ['score fields partly null', matchPayload({ runs: null }), 'response.matches[0]'],
    ['a string score', matchPayload({ runs: '42' }), 'response.matches[0].runs'],
    ['a fractional wicket count', matchPayload({ wickets: 2.5 }), 'response.matches[0].wickets'],
    ['a negative lastSeq', matchPayload({ lastSeq: -1 }), 'response.matches[0].lastSeq'],
    ['innings 0', matchPayload({ innings: 0 }), 'response.matches[0].innings'],
    ['a non-finite run rate', matchPayload({ runRate: Number.POSITIVE_INFINITY }), 'response.matches[0].runRate'],
  ])('rejects %s', (_label, match, path) => {
    expectInvalid(() => parseMatchListResponse({ matches: [match] }), path)
  })

  it('rejects duplicate match ids', () => {
    expectInvalid(() => parseMatchListResponse({ matches: [matchPayload(), matchPayload()] }), 'response.matches[1].id')
  })
})

describe('parseBallEvent', () => {
  it('parses a ball with player names', () => {
    const ball = parseBallEvent(ballPayload(1), 'ball')
    expect(ball).toEqual(ballPayload(1))
    expect(ball).toMatchObject({ strikerName: 'Striker One', nonStrikerName: 'Partner Two', bowlerName: 'Bowler Eleven', playerOutName: null })
  })

  it('keeps null player names as null', () => {
    const ball = parseBallEvent(ballPayload(1, { strikerName: null, nonStrikerName: null, bowlerName: null }), 'ball')
    expect(ball).toMatchObject({ strikerName: null, nonStrikerName: null, bowlerName: null, playerOutName: null, strikerId: 'team1-p01' })
  })

  it('parses a wicket with the dismissed and incoming batters', () => {
    const wicket = ballPayload(3, {
      runsBat: 0,
      totalRuns: 0,
      runsAfter: 2,
      isWicket: true,
      wicketType: 'caught',
      playerOutId: 'team1-p01',
      playerOutName: 'Striker One',
      nextBatterId: 'team1-p03',
      wicketsAfter: 1,
    })
    expect(parseBallEvent(wicket, 'ball')).toEqual(wicket)
  })

  it('accepts a wicket whose dismissed player has no name', () => {
    const wicket = ballPayload(3, { runsBat: 0, totalRuns: 0, runsAfter: 2, isWicket: true, wicketType: 'bowled', playerOutId: 'team1-p01', playerOutName: null, wicketsAfter: 1 })
    expect(parseBallEvent(wicket, 'ball').playerOutName).toBeNull()
  })

  it('parses a wide, which does not advance the ball number', () => {
    // After 6 legal balls: a wide is still ball 1 of over 1.
    const wide = ballPayload(7, {
      over: 1,
      ballInOver: 1,
      runsBat: 0,
      widePenalty: 1,
      extraRuns: 1,
      totalRuns: 1,
      extraType: 'WIDE',
      isLegal: false,
      runsAfter: 7,
      legalBallsAfter: 6,
    })
    expect(parseBallEvent(wide, 'ball')).toEqual(wide)
  })

  it.each([
    ['a non-object', null, 'ball'],
    ['another message type', ballPayload(1, { type: 'ready' as 'ball' }), 'ball.type'],
    ['a missing seq', without(ballPayload(1) as unknown as Record<string, unknown>, 'seq'), 'ball.seq'],
    ['seq 0', ballPayload(1, { seq: 0 }), 'ball.seq'],
    ['a fractional seq', ballPayload(1, { seq: 1.5 }), 'ball.seq'],
    ['a string seq', ballPayload(1, { seq: '1' as unknown as number }), 'ball.seq'],
    ['innings 3', ballPayload(1, { innings: 3 as 1 }), 'ball.innings'],
    ['ballInOver 7', ballPayload(1, { ballInOver: 7 }), 'ball.ballInOver'],
    ['a null striker id', ballPayload(1, { strikerId: null as unknown as string }), 'ball.strikerId'],
    ['a widePenalty of 2', ballPayload(1, { widePenalty: 2 as 1 }), 'ball.widePenalty'],
    ['an unknown wicket type', ballPayload(1, { wicketType: 'obstructing' as 'bowled' }), 'ball.wicketType'],
    ['an empty name', ballPayload(1, { strikerName: '' }), 'ball.strikerName'],
    ['a missing name field', without(ballPayload(1) as unknown as Record<string, unknown>, 'bowlerName'), 'ball.bowlerName'],
    ['extras that do not add up', ballPayload(1, { extraRuns: 1, totalRuns: 2 }), 'ball.extraRuns'],
    ['a wrong total', ballPayload(1, { totalRuns: 4 }), 'ball.totalRuns'],
    ['isLegal on a no-ball', ballPayload(1, { noBallPenalty: 1, extraRuns: 1, totalRuns: 2, extraType: 'NO_BALL' }), 'ball.isLegal'],
    ['isWicket without a wicket type', ballPayload(1, { isWicket: true }), 'ball.isWicket'],
    ['a wicket without playerOutId', ballPayload(1, { isWicket: true, wicketType: 'lbw' }), 'ball.playerOutId'],
    ['nextBatterId without a wicket', ballPayload(1, { nextBatterId: 'team1-p03' }), 'ball.nextBatterId'],
    ['playerOutName without playerOutId', ballPayload(1, { playerOutName: 'Someone' }), 'ball.playerOutName'],
    ['a wrong extraType', ballPayload(1, { extraType: 'BYE' }), 'ball.extraType'],
    ['legalBallsAfter too low', ballPayload(1, { legalBallsAfter: 0 }), 'ball.legalBallsAfter'],
    ['a ballInOver that does not match legalBallsAfter', ballPayload(1, { ballInOver: 2 }), 'ball.ballInOver'],
  ])('rejects %s', (_label, ball, path) => {
    expectInvalid(() => parseBallEvent(ball, 'ball'), path)
  })
})

describe('parseBallHistoryResponse', () => {
  const request = { matchId: 'demo', since: 0 }

  it('parses contiguous balls after since', () => {
    expect(parseBallHistoryResponse({ balls: ballRange(36, 3) }, { matchId: 'demo', since: 36 }).map((b) => b.seq)).toEqual([37, 38, 39])
  })

  it('accepts an empty history', () => {
    expect(parseBallHistoryResponse({ balls: [] }, request)).toEqual([])
  })

  it.each([
    ['a missing balls array', {}, 'response.balls'],
    ['balls that is not an array', { balls: {} }, 'response.balls'],
    ['an invalid ball', { balls: [ballPayload(1, { runsAfter: -1 })] }, 'response.balls[0].runsAfter'],
  ])('rejects %s', (_label, data, path) => {
    expectInvalid(() => parseBallHistoryResponse(data, request), path)
  })

  it.each([
    ['a duplicate seq', [ballPayload(1), ballPayload(1)], 'response.balls[1].seq'],
    ['a gap', [ballPayload(1), ballPayload(3)], 'response.balls[1].seq'],
    ['descending order', [ballPayload(2), ballPayload(1)], 'response.balls[0].seq'],
    ['a first ball that is not since+1', [ballPayload(2)], 'response.balls[0].seq'],
  ])('rejects %s', (_label, balls, path) => {
    expectInvalid(() => parseBallHistoryResponse({ balls }, request), path)
  })

  it('rejects a ball at or before since', () => {
    expectInvalid(() => parseBallHistoryResponse({ balls: [ballPayload(5)] }, { matchId: 'demo', since: 5 }), 'response.balls[0].seq')
  })

  it('rejects a ball of another match', () => {
    expectInvalid(() => parseBallHistoryResponse({ balls: [ballPayload(1, { matchId: 'other' })] }, request), 'response.balls[0].matchId')
  })
})
