import { describe, expect, it } from 'vitest'
import { openingBalls } from '../../test/fixtures/innings'
import { ballsOfLoop, buildScorecard } from './scorecard'

describe('buildScorecard', () => {
  it('adds up to the innings total: batters, extras, and bowlers with byes left out', () => {
    const balls = openingBalls()
    const [card] = buildScorecard(balls)
    const last = balls.at(-1)!
    expect(card!.innings).toBe(1)
    expect(card!.total).toEqual({ runs: last.runsAfter, wickets: last.wicketsAfter, legalBalls: last.legalBallsAfter })
    const batted = card!.batting.reduce((t, l) => t + l.runs, 0)
    expect(batted + card!.extras.total).toBe(last.runsAfter)
    const conceded = card!.bowling.reduce((t, l) => t + l.runs, 0)
    expect(conceded).toBe(last.runsAfter - card!.extras.byes - card!.extras.legByes)
    expect(card!.bowling.reduce((t, l) => t + l.legalBalls, 0)).toBe(last.legalBallsAfter)
    expect(card!.batting.filter((l) => l.out)).toHaveLength(last.wicketsAfter)
  })

  it('keeps only the asked loop, and is empty without balls', () => {
    expect(buildScorecard([])).toEqual([])
    const balls = openingBalls()
    expect(ballsOfLoop(balls, 2)).toEqual([])
    expect(ballsOfLoop(balls)).toHaveLength(balls.length)
  })
})
