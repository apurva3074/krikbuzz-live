import { describe, expect, it } from 'vitest'
import { prediction } from '../../test/fixtures/predictions'
import { leaderboard } from '../../test/fixtures/predictions'
import { matchDay, ordinal, rankText, recentCalls, totals, matchRecord } from './predictionRecord'

const match = { id: 'demo', name: 'Demo', teams: [], status: 'LIVE' as const, format: 'T20' as const, startsAt: null }

describe('profile record', () => {
  it('counts right, next-to-it and accuracy over finished calls only', () => {
    const record = matchRecord(match, [
      prediction({ over: 4, status: 'PENDING' }),
      prediction({ over: 3, status: 'VOID' }),
      prediction({ over: 2, status: 'SETTLED', points: 10, actualRuns: 8 }),
      prediction({ over: 1, status: 'SETTLED', points: 3, actualRuns: 12 }),
      prediction({ over: 0, status: 'SETTLED', points: 0, actualRuns: 20 }),
    ])
    expect(record).toMatchObject({ teams: 'Demo', predictions: 5, correct: 1, neighbour: 1, settled: 3, pending: 1, points: 13 })
    expect(totals([record]).accuracy).toBe(33)
    expect(totals([]).accuracy).toBeNull()
  })

  it('places the user on a leaderboard', () => {
    const board = leaderboard(5, [
      { userId: 'u1', name: 'Ravi', points: 23, rank: 1 },
      { userId: 'u2', name: 'Asha', points: 13, rank: 2 },
    ])
    expect(rankText(board, 'u2')).toBe('2nd of 2')
    expect(rankText(board, 'nobody')).toBeNull()
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 101].map(ordinal)).toEqual(['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '22nd', '101st'])
  })

  it('lists the latest calls first with their outcome and points', () => {
    const calls = recentCalls([
      {
        teams: 'A v B',
        predictions: [
          prediction({ over: 5, status: 'SETTLED', points: 3, actualRuns: 13, createdAt: '2026-12-27T10:00:00Z' }),
          prediction({ over: 6, status: 'PENDING', createdAt: '2026-12-27T11:00:00Z' }),
        ],
      },
      { teams: 'C v D', predictions: [prediction({ over: 2, status: 'VOID', bucket: '11+', createdAt: '2026-12-26T10:00:00Z' })] },
    ])
    expect(calls.map((c) => [c.over, c.teams, c.range, c.outcome, c.detail, c.pointsText])).toEqual([
      [7, 'A v B', '6–10', 'Pending', 'Waiting for the over to finish.', '–'],
      [6, 'A v B', '6–10', 'Next to it', 'It went for 13.', '+3'],
      [3, 'C v D', '11+', 'Void', 'The over wasn’t finished.', '–'],
    ])
  })

  it('dates matches relative to today', () => {
    const now = new Date(2026, 11, 27, 12)
    expect(matchDay(new Date(2026, 11, 27, 9).toISOString(), now)).toBe('Today')
    expect(matchDay(new Date(2026, 11, 26, 20).toISOString(), now)).toBe('Yesterday')
    expect(matchDay(new Date(2026, 11, 28, 9).toISOString(), now)).toBe('Tomorrow')
    expect(matchDay(new Date(2026, 11, 25, 9).toISOString(), now)).toBe('Fri')
    expect(matchDay(new Date(2026, 10, 3, 9).toISOString(), now)).toBe('3 Nov')
    expect(matchDay(null, now)).toBe('–')
  })
})
