import { describe, expect, it } from 'vitest'
import { leaderboard } from '../../test/fixtures/predictions'
import { allTimeEntries, yourPlace } from './leaderboardView'

const entry = (userId: string, name: string, points: number, rank: number) => ({ userId, name, points, rank })

describe('leaderboard view', () => {
  it('sums points per fan across matches and ranks ties together', () => {
    const entries = allTimeEntries([
      leaderboard(1, [entry('a', 'Asha', 10, 1), entry('r', 'Ravi', 3, 2)]),
      leaderboard(2, [entry('r', 'Ravi', 10, 1), entry('m', 'Meera', 13, 1)]),
    ])
    expect(entries.map((e) => [e.rank, e.name, e.points])).toEqual([
      [1, 'Meera', 13],
      [1, 'Ravi', 13],
      [3, 'Asha', 10],
    ])
    expect(allTimeEntries([])).toEqual([])
  })

  it('says how far the fan is behind the next place up', () => {
    const table = [entry('m', 'Meera', 20, 1), entry('r', 'Ravi', 13, 2), entry('a', 'Asha', 10, 3)]
    expect(yourPlace(table, 'a')).toEqual({ rank: '3rd', points: 10, gap: '3 points behind Ravi in 2nd.' })
    expect(yourPlace(table, 'r')?.gap).toBe('7 points behind Meera.')
    expect(yourPlace(table, 'm')?.gap).toBe('Top of the table.')
    expect(yourPlace([entry('m', 'Meera', 5, 1), entry('a', 'Asha', 5, 1)], 'a')?.gap).toBe('Level with Meera at the top.')
    expect(yourPlace(table, 'nobody')).toBeNull()
  })
})
