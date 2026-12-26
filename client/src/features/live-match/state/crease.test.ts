import { describe, expect, it } from 'vitest'
import {
  LAST_WICKET_SCRIPT,
  LAST_WICKET_START,
  LOOP_END_SCRIPT,
  LOOP_END_START,
  openingBalls,
  scriptInnings,
} from '../../../test/fixtures/innings'
import { completedRunningRuns, creaseAfter, endsInningsByWicket, endsOver } from './crease'

// Engine-verified scenario (see test/fixtures/innings.ts): balls 1–11 of the match.
const balls = openingBalls()
const ball = (seq: number) => balls[seq - 1]!

describe('completedRunningRuns', () => {
  it('counts runs off the bat, but not a boundary 4 or 6', () => {
    expect(completedRunningRuns({ runsBat: 3, wideCompletedRuns: 0, byeRuns: 0, legByeRuns: 0 })).toBe(3)
    expect(completedRunningRuns({ runsBat: 4, wideCompletedRuns: 0, byeRuns: 0, legByeRuns: 0 })).toBe(0)
    expect(completedRunningRuns({ runsBat: 6, wideCompletedRuns: 0, byeRuns: 0, legByeRuns: 0 })).toBe(0)
  })

  it('counts runs completed off a wide, byes and leg byes, but never penalty runs', () => {
    expect(completedRunningRuns(ball(11))).toBe(1) // wide + 1 run
    expect(completedRunningRuns(ball(6))).toBe(1) // leg bye
    expect(completedRunningRuns(ball(8))).toBe(1) // bye
    expect(completedRunningRuns(ball(3))).toBe(0) // plain wide: penalty only
  })
})

describe('endsOver / endsInningsByWicket', () => {
  it('ends an over only on the sixth legal ball', () => {
    expect(balls.filter(endsOver).map((b) => b.seq)).toEqual([8])
  })

  it('a wicket with no incoming batter ends the innings', () => {
    const [lastWicket] = scriptInnings(LAST_WICKET_START, LAST_WICKET_SCRIPT)
    expect(endsInningsByWicket(lastWicket!)).toBe(true)
    expect(endsInningsByWicket(ball(9))).toBe(false)
  })
})

describe('creaseAfter', () => {
  it('predicts exactly the positions the backend sent for every next delivery', () => {
    for (let seq = 1; seq < balls.length; seq += 1) {
      const next = ball(seq + 1)
      expect(creaseAfter(ball(seq)), `after ball ${seq}`).toEqual({
        strikerId: next.strikerId,
        nonStrikerId: next.nonStrikerId,
        // Null between overs: the next over's bowler is chosen then.
        bowlerId: endsOver(ball(seq)) ? null : next.bowlerId,
      })
    }
  })

  it('rotates strike on an odd number of completed runs', () => {
    expect(creaseAfter(ball(1))).toEqual({ strikerId: 'team1-p02', nonStrikerId: 'team1-p01', bowlerId: 'team2-p11' })
  })

  it('keeps strike on a dot ball, an even number of runs and a boundary', () => {
    for (const seq of [2, 4, 7]) {
      expect(creaseAfter(ball(seq))).toMatchObject({ strikerId: ball(seq).strikerId, nonStrikerId: ball(seq).nonStrikerId })
    }
  })

  it('keeps strike and the bowler on a plain wide', () => {
    expect(creaseAfter(ball(3))).toEqual({ strikerId: 'team1-p02', nonStrikerId: 'team1-p01', bowlerId: 'team2-p11' })
  })

  it('rotates on a run taken off a no-ball, which is not a legal ball', () => {
    expect(ball(5).isLegal).toBe(false)
    expect(creaseAfter(ball(5))).toMatchObject({ strikerId: 'team1-p01', nonStrikerId: 'team1-p02' })
  })

  it('rotates on a single leg bye', () => {
    expect(creaseAfter(ball(6))).toMatchObject({ strikerId: 'team1-p02', nonStrikerId: 'team1-p01' })
  })

  it('at the end of an over, rotates for the run and again for the over, and clears the bowler', () => {
    // Ball 8: p02 on strike, 1 bye on the 6th legal ball: p02 keeps strike for the next over.
    expect(creaseAfter(ball(8))).toEqual({ strikerId: 'team1-p02', nonStrikerId: 'team1-p01', bowlerId: null })
  })

  it('puts the incoming batter where the dismissed striker was', () => {
    expect(creaseAfter(ball(9))).toEqual({ strikerId: 'team1-p03', nonStrikerId: 'team1-p01', bowlerId: 'team2-p10' })
  })

  it('replaces a run-out batter in the position they reached after the completed run', () => {
    // Ball 10: p03 and p01 complete a run (p01 is now at the striker's end) and p01 is run out there.
    expect(creaseAfter(ball(10))).toEqual({ strikerId: 'team1-p04', nonStrikerId: 'team1-p03', bowlerId: 'team2-p10' })
  })

  it('rotates on a run completed off a wide', () => {
    expect(creaseAfter(ball(11))).toEqual({ strikerId: 'team1-p03', nonStrikerId: 'team1-p04', bowlerId: 'team2-p10' })
  })

  it('returns null when a wicket ends the innings, including a stumping off a wide', () => {
    expect(creaseAfter(scriptInnings(LAST_WICKET_START, LAST_WICKET_SCRIPT)[0]!)).toBeNull()
    expect(creaseAfter(scriptInnings(LOOP_END_START, LOOP_END_SCRIPT)[0]!)).toBeNull()
  })

  it('does not modify the ball', () => {
    const copy = structuredClone(ball(10))
    creaseAfter(ball(10))
    expect(ball(10)).toEqual(copy)
  })
})
