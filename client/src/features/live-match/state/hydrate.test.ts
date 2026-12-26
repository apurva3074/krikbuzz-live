import { describe, expect, it } from 'vitest'
import { parseMatch } from '../../../api/matches.parse'
import type { BallEvent } from '../../../api/types/ball'
import type { Match } from '../../../api/types/match'
import { unscoredMatchPayload } from '../../../test/fixtures/matches'
import {
  dotBallScript,
  LAST_WICKET_SCRIPT,
  LAST_WICKET_START,
  openingBalls,
  scriptInnings,
  SECOND_INNINGS_START,
  summaryPayloadAfter,
  testPlayerName,
} from '../../../test/fixtures/innings'
import { hydrateLiveMatch } from './hydrate'
import { RECENT_BALL_LIMIT, type LiveMatch } from './liveMatch.types'

const balls = openingBalls()
const ball = (seq: number) => balls[seq - 1]!
const summary = (payload: Record<string, unknown>): Match => parseMatch(payload, 'summary')
const historyFrom = (since: number, all: readonly BallEvent[]) => ({ since, balls: all.filter((b) => b.seq > since) })

function hydrated(match: Match, history: { since: number; balls: readonly BallEvent[] }): LiveMatch {
  const result = hydrateLiveMatch(match, history)
  if (!result.ok) throw new Error(`hydration failed: ${result.error.message}`)
  return result.live
}

describe('hydrateLiveMatch', () => {
  it('starts an upcoming match without a score from an empty history', () => {
    const live = hydrated(summary(unscoredMatchPayload({ id: 'demo' })), { since: 0, balls: [] })
    expect(live).toEqual({
      match: { id: 'demo', name: 'Krikbuzz Live Demo Match', status: 'UPCOMING', teams: expect.any(Array) },
      score: null,
      battingTeamId: null,
      crease: null,
      limits: null,
      target: null,
      cursor: 0,
      recentBalls: [],
      playerNames: {},
      sync: { kind: 'in-sync' },
    })
  })

  it('keeps the summary score of a live match and does not add the history to it', () => {
    const match = summary(summaryPayloadAfter(ball(11)))
    const live = hydrated(match, historyFrom(0, balls))

    // Exactly the summary's values: adding the 11 balls' runs again would double them.
    expect(live.score).toEqual({ innings: 1, runs: match.runs, wickets: 2, legalBalls: 8, runRate: match.runRate })
    expect(live.score!.runs).toBe(ball(11).runsAfter)
    expect(live.cursor).toBe(11)
    expect(live.battingTeamId).toBe('team1')
    expect(live.recentBalls.map((b) => b.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11])
    expect(live.sync).toEqual({ kind: 'in-sync' })
  })

  it('takes the score from the summary even where it differs from the last ball', () => {
    // The summary is authoritative; hydration never recomputes it from balls.
    const match = summary(summaryPayloadAfter(ball(11), { runRate: 13.71 }))
    expect(hydrated(match, historyFrom(0, balls)).score!.runRate).toBe(13.71)
  })

  it('derives the crease for the next delivery from the snapshot ball', () => {
    const live = hydrated(summary(summaryPayloadAfter(ball(11))), historyFrom(0, balls))
    expect(live.crease).toEqual({ strikerId: 'team1-p03', nonStrikerId: 'team1-p04', bowlerId: 'team2-p10' })
  })

  it('collects player names from the history', () => {
    const live = hydrated(summary(summaryPayloadAfter(ball(11))), historyFrom(0, balls))
    expect(live.playerNames).toEqual({
      'team1-p01': testPlayerName('team1-p01'),
      'team1-p02': testPlayerName('team1-p02'),
      'team1-p03': testPlayerName('team1-p03'),
      'team1-p04': testPlayerName('team1-p04'),
      'team2-p10': testPlayerName('team2-p10'),
      'team2-p11': testPlayerName('team2-p11'),
    })
  })

  it('never invents names: null names stay out of the lookup', () => {
    const unnamed = openingBalls(() => null)
    const live = hydrated(summary(summaryPayloadAfter(unnamed[10]!)), historyFrom(0, unnamed))
    expect(live.playerNames).toEqual({})
    expect(live.crease).toMatchObject({ strikerId: 'team1-p03' })
  })

  it('hydrates from a recent window of the history (since > 0)', () => {
    const live = hydrated(summary(summaryPayloadAfter(ball(11))), historyFrom(5, balls))
    expect(live.recentBalls.map((b) => b.seq)).toEqual([6, 7, 8, 9, 10, 11])
    expect(live.cursor).toBe(11)
    expect(live.score!.runs).toBe(ball(11).runsAfter)
  })

  it('applies history balls newer than the summary as live deliveries', () => {
    // The summary was read after ball 8; by the time the history was read, balls 9–11 existed.
    const live = hydrated(summary(summaryPayloadAfter(ball(8))), historyFrom(0, balls))
    expect(live.cursor).toBe(11)
    expect(live.score).toMatchObject({ runs: ball(11).runsAfter, wickets: 2, legalBalls: 8 })
    expect(live.crease).toEqual({ strikerId: 'team1-p03', nonStrikerId: 'team1-p04', bowlerId: 'team2-p10' })
    expect(live.recentBalls).toHaveLength(11)
  })

  it('applies balls of a match that had no score yet when the summary was read', () => {
    const live = hydrated(summary(unscoredMatchPayload({ id: 'demo' })), historyFrom(0, balls.slice(0, 2)))
    expect(live.cursor).toBe(2)
    expect(live.score).toMatchObject({ innings: 1, runs: 1, wickets: 0, legalBalls: 2 })
    expect(live.battingTeamId).toBe('team1')
  })

  it('accepts an empty history at the snapshot, leaving the crease unknown', () => {
    const live = hydrated(summary(summaryPayloadAfter(ball(11))), { since: 11, balls: [] })
    expect(live).toMatchObject({ cursor: 11, recentBalls: [], crease: null })
    expect(live.score!.runs).toBe(ball(11).runsAfter)
  })

  it('keeps the next innings from the summary after the innings ended, with the openers unknown', () => {
    // MatchState moves to innings 2 (0/0) as soon as ball 70 ends innings 1.
    const [lastWicket] = scriptInnings(LAST_WICKET_START, LAST_WICKET_SCRIPT)
    const match = summary(
      summaryPayloadAfter(lastWicket!, {
        innings: 2,
        runs: 0,
        wickets: 0,
        legalBalls: 0,
        runRate: 0,
        battingTeamId: 'team2',
        teams: [
          { id: 'team1', name: 'Coastal Comets', shortName: 'COM', batting: false },
          { id: 'team2', name: 'Highland Hawks', shortName: 'HAW', batting: true },
        ],
      }),
    )
    const live = hydrated(match, { since: 69, balls: [lastWicket!] })
    expect(live.score).toEqual({ innings: 2, runs: 0, wickets: 0, legalBalls: 0, runRate: 0 })
    expect(live.battingTeamId).toBe('team2')
    expect(live.crease).toBeNull()
    expect(live.recentBalls).toEqual([lastWicket])
    expect(SECOND_INNINGS_START.firstSeq).toBe(live.cursor + 1)
  })

  it('hydrates a completed match and keeps its status and score', () => {
    const live = hydrated(summary(summaryPayloadAfter(ball(11), { status: 'COMPLETED' })), historyFrom(0, balls))
    expect(live.match.status).toBe('COMPLETED')
    expect(live.score!.runs).toBe(ball(11).runsAfter)
  })

  it(`keeps only the latest ${RECENT_BALL_LIMIT} balls in the feed`, () => {
    const firstInnings = scriptInnings(
      { matchId: 'demo', loopNo: 1, innings: 1, firstSeq: 1, runs: 0, wickets: 0, legalBalls: 0 },
      dotBallScript(120, ['team1-p01', 'team1-p02'], ['team2-p11', 'team2-p10']),
    )
    // Innings 1 ends on its 120th legal ball; innings 2 opens at seq 121.
    const secondInnings = scriptInnings(
      { matchId: 'demo', loopNo: 1, innings: 2, firstSeq: 121, runs: 0, wickets: 0, legalBalls: 0 },
      dotBallScript(10, ['team2-p01', 'team2-p02'], ['team1-p11', 'team1-p10']),
    )
    const all = [...firstInnings, ...secondInnings]
    const live = hydrated(summary(summaryPayloadAfter(all.at(-1)!)), { since: 0, balls: all })
    expect(live.recentBalls).toHaveLength(RECENT_BALL_LIMIT)
    expect(live.recentBalls[0]!.seq).toBe(11)
    expect(live.recentBalls.at(-1)!.seq).toBe(130)
    expect(live.battingTeamId).toBe('team2')
  })

  describe('failures', () => {
    const match = summary(summaryPayloadAfter(ball(11)))

    it('rejects a history that starts after the snapshot', () => {
      const result = hydrateLiveMatch(match, { since: 12, balls: [] })
      expect(result).toMatchObject({ ok: false, error: { kind: 'history-does-not-connect' } })
    })

    it('rejects a history that does not reach the snapshot', () => {
      const result = hydrateLiveMatch(match, historyFrom(0, balls.slice(0, 5)))
      expect(result).toMatchObject({ ok: false, error: { kind: 'history-incomplete' } })
    })

    it('rejects an empty history when the snapshot has balls after since', () => {
      expect(hydrateLiveMatch(match, { since: 0, balls: [] })).toMatchObject({ ok: false, error: { kind: 'history-incomplete' } })
    })

    it('rejects a history with a gap or out of order', () => {
      const withGap = [...balls.slice(0, 4), ...balls.slice(5)]
      expect(hydrateLiveMatch(match, { since: 0, balls: withGap })).toMatchObject({ ok: false, error: { kind: 'invalid-history' } })
      const swapped = [ball(2), ball(1), ...balls.slice(2)]
      expect(hydrateLiveMatch(match, { since: 0, balls: swapped })).toMatchObject({ ok: false, error: { kind: 'invalid-history' } })
    })

    it('rejects a history that does not start at since + 1', () => {
      expect(hydrateLiveMatch(match, { since: 0, balls: balls.slice(1) })).toMatchObject({ ok: false, error: { kind: 'invalid-history' } })
    })

    it("rejects another match's balls", () => {
      const other = balls.map((b) => ({ ...b, matchId: 'other' }))
      expect(hydrateLiveMatch(match, { since: 0, balls: other })).toMatchObject({ ok: false, error: { kind: 'invalid-history' } })
    })

    it('rejects an invalid since', () => {
      expect(hydrateLiveMatch(match, { since: -1, balls: [] })).toMatchObject({ ok: false, error: { kind: 'invalid-history' } })
      expect(hydrateLiveMatch(match, { since: 1.5, balls: [] })).toMatchObject({ ok: false, error: { kind: 'invalid-history' } })
    })
  })
})
