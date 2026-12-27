import { describe, expect, it } from 'vitest'
import { ballPayload, ballRange } from '../../../test/fixtures/matches'
import { endsOver } from '../state/crease'
import { overRuns } from './overRuns'

describe('overRuns', () => {
  it('reads each over from the running totals and marks the over in progress', () => {
    // Twelve singles, then a four off the first ball of over 3.
    const balls = [...ballRange(0, 12), ballPayload(13, { runsBat: 4, totalRuns: 4, runsAfter: 16 })]
    expect(overRuns(balls, endsOver)).toEqual([
      { over: 1, runs: 6, wicket: false, current: false },
      { over: 2, runs: 6, wicket: false, current: false },
      { over: 3, runs: 4, wicket: false, current: true },
    ])
  })

  it('leaves out the runs of an over whose start is older than the known balls, and flags wickets', () => {
    const balls = [
      ballPayload(10, { runsAfter: 10 }),
      ballPayload(11, { runsAfter: 11 }),
      ballPayload(12, { runsAfter: 11, runsBat: 0, totalRuns: 0, isWicket: true, wicketType: 'bowled', playerOutId: 'team1-p01', nextBatterId: 'team1-p03' }),
      ballPayload(13, { runsAfter: 12 }),
    ]
    expect(overRuns(balls, endsOver)).toEqual([
      { over: 2, runs: null, wicket: true, current: false },
      { over: 3, runs: 1, wicket: false, current: true },
    ])
  })

  it('has nothing to show before the first ball', () => {
    expect(overRuns([], endsOver)).toEqual([])
  })
})
