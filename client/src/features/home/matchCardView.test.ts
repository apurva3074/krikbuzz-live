import { describe, expect, it } from 'vitest'
import { parseMatchListResponse } from '../../api/matches.parse'
import type { Match } from '../../api/types/match'
import { matchPayload, unscoredMatchPayload } from '../../test/fixtures/matches'
import { formatStart, groupMatches, matchCardView } from './matchCardView'

const NOW = new Date('2026-12-27T10:00:00.000Z')
const UTC = { now: NOW, timeZone: 'UTC' }

const parse = (...payloads: Record<string, unknown>[]): Match[] => parseMatchListResponse({ matches: payloads })
const one = (payload: Record<string, unknown>): Match => parse(payload)[0]!

const WON = { loopNo: 1, resultType: 'WON_BY_WICKETS', winnerTeamId: 'team2', margin: 4, summary: 'Highland Hawks won by 4 wickets' }

describe('formatStart', () => {
  it('names today, tomorrow and yesterday, and dates further away', () => {
    expect(formatStart('2026-12-27T14:30:00.000Z', UTC)).toBe('Today, 14:30')
    expect(formatStart('2026-12-28T09:05:00.000Z', UTC)).toBe('Tomorrow, 09:05')
    expect(formatStart('2026-12-26T18:00:00.000Z', UTC)).toBe('Yesterday, 18:00')
    expect(formatStart('2026-12-31T14:30:00.000Z', UTC)).toBe('Thu 31 Dec, 14:30')
    expect(formatStart('2027-01-02T14:30:00.000Z', UTC)).toBe('Sat 2 Jan 2027, 14:30')
  })

  it('uses the viewer’s time zone for the day', () => {
    expect(formatStart('2026-12-27T20:00:00.000Z', { now: NOW, timeZone: 'Asia/Kolkata' })).toBe('Tomorrow, 01:30')
  })
})

describe('matchCardView', () => {
  it('shows a live match with the batting side’s score, run rate and the previous loop’s result', () => {
    const view = matchCardView(one(matchPayload({ latestResult: WON })), UTC)
    expect(view).toMatchObject({ label: 'Live', meta: 'T20 · Krikbuzz Oval', cta: 'Follow live', previousResult: 'Last game: Highland Hawks won by 4 wickets' })
    expect(view.note).toBe('Coastal Comets batting · Innings 1 · RR 7.00')
    expect(view.sides).toEqual([
      { id: 'team1', name: 'Coastal Comets', shortName: 'COM', score: '42/2', detail: '6.0 ov', batting: true, won: false },
      { id: 'team2', name: 'Highland Hawks', shortName: 'HAW', score: null, detail: 'Yet to bat', batting: false, won: false },
    ])
  })

  it('shows a live match before its first ball as about to start', () => {
    expect(matchCardView(one(matchPayload({ runs: 0, wickets: 0, legalBalls: 0, runRate: 0, lastSeq: 0 }))).note).toBe('About to start')
  })

  it('shows an upcoming match’s start time, or that it is not scheduled yet', () => {
    expect(matchCardView(one(unscoredMatchPayload({ startsAt: '2026-12-28T09:00:00.000Z' })), UTC)).toMatchObject({
      label: 'Upcoming',
      note: 'Starts Tomorrow, 09:00',
      cta: 'View match',
      previousResult: null,
    })
    expect(matchCardView(one(unscoredMatchPayload()), UTC).note).toBe('Start time to be confirmed')
  })

  it('shows a completed match’s result and marks the winner', () => {
    const view = matchCardView(
      one(
        matchPayload({
          status: 'COMPLETED',
          format: 'ODI',
          venue: null,
          innings: 2,
          teams: [
            { id: 'team1', name: 'Coastal Comets', shortName: 'COM', batting: false },
            { id: 'team2', name: 'Highland Hawks', shortName: 'HAW', batting: true },
          ],
          battingTeamId: 'team2',
          runs: 151,
          wickets: 6,
          legalBalls: 112,
          latestResult: WON,
        }),
      ),
    )
    expect(view).toMatchObject({ label: 'Result', meta: 'ODI', note: 'Highland Hawks won by 4 wickets', cta: 'Scorecard', previousResult: null })
    expect(view.sides.map((s) => [s.name, s.score, s.detail, s.won, s.batting])).toEqual([
      ['Coastal Comets', null, null, false, false],
      ['Highland Hawks', '151/6', '18.4 ov', true, false],
    ])
  })

  it('says a completed match without a stored result is finished', () => {
    expect(matchCardView(one(unscoredMatchPayload({ status: 'COMPLETED' }))).note).toBe('Match finished')
  })
})

describe('groupMatches', () => {
  it('groups by status: upcoming soonest first, completed most recent first', () => {
    const matches = parse(
      unscoredMatchPayload({ id: 'old', status: 'COMPLETED', startsAt: '2026-12-01T09:00:00.000Z' }),
      matchPayload({ id: 'live' }),
      unscoredMatchPayload({ id: 'tbc' }),
      unscoredMatchPayload({ id: 'later', startsAt: '2027-01-10T09:00:00.000Z' }),
      unscoredMatchPayload({ id: 'soon', startsAt: '2026-12-28T09:00:00.000Z' }),
      unscoredMatchPayload({ id: 'recent', status: 'COMPLETED', startsAt: '2026-12-20T09:00:00.000Z' }),
    )
    const groups = groupMatches(matches)
    expect(groups.live.map((m) => m.id)).toEqual(['live'])
    expect(groups.upcoming.map((m) => m.id)).toEqual(['soon', 'later', 'tbc'])
    expect(groups.completed.map((m) => m.id)).toEqual(['recent', 'old'])
  })
})
