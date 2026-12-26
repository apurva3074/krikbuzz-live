import { describe, expect, it } from 'vitest'
import {
  LAST_WICKET_SCRIPT,
  LAST_WICKET_START,
  openingBalls,
  OPENING_START,
  scriptInnings,
  SECOND_INNINGS_SCRIPT,
  SECOND_INNINGS_START,
} from '../../../test/fixtures/innings'
import { deliveryMark, deliveryMatchup, deliveryNumber, deliveryResult, dismissal, groupByOver } from './deliveryFormat'

// Engine-verified opening scenario: single, dot, wide, four, no-ball + 1, leg bye, two,
// bye (end of over 1), caught, run-out after a run, wide + 1 completed run.
const balls = openingBalls()

describe('deliveryMark', () => {
  it('gives scorebook marks for each kind of delivery', () => {
    expect(balls.map((ball) => deliveryMark(ball).label)).toEqual(['1', '•', 'Wd', '4', '2Nb', '1Lb', '2', '1B', 'W', 'W', '2Wd'])
  })

  it('classifies wickets, boundaries, extras, runs and dots', () => {
    expect(balls.map((ball) => deliveryMark(ball).kind)).toEqual(['run', 'dot', 'extra', 'boundary', 'extra', 'extra', 'run', 'extra', 'wicket', 'wicket', 'extra'])
  })

  it('marks a six as a boundary', () => {
    const [six] = scriptInnings(OPENING_START, [{ strikerId: 'team1-p01', nonStrikerId: 'team1-p02', bowlerId: 'team2-p11', runsBat: 6 }])
    expect(deliveryMark(six!)).toEqual({ label: '6', kind: 'boundary' })
  })
})

describe('deliveryResult', () => {
  it('describes each delivery from its fields', () => {
    expect(balls.map(deliveryResult)).toEqual([
      '1 run',
      'Dot ball',
      'Wide, 1 run',
      'Four',
      'No ball, 1 run off the bat',
      'Leg bye, 1 run',
      '2 runs',
      'Bye, 1 run',
      'Wicket: caught',
      '1 run · Wicket: run out',
      'Wide, 2 runs',
    ])
  })
})

describe('deliveryNumber', () => {
  it('uses over.ball, where a wide shares the number of the ball still to come', () => {
    expect(balls.map(deliveryNumber)).toEqual(['0.1', '0.2', '0.3', '0.3', '0.4', '0.4', '0.5', '0.6', '1.1', '1.2', '1.3'])
  })
})

describe('deliveryMatchup / dismissal', () => {
  it('names the bowler and striker', () => {
    expect(deliveryMatchup(balls[0]!)).toBe('Hawks Player 11 to Comets Player 1')
  })

  it('never invents a name', () => {
    const unnamed = openingBalls(() => null)
    expect(deliveryMatchup(unnamed[0]!)).toBe('Unknown bowler to unknown batter')
    expect(dismissal(unnamed[8]!)).toBe('Batter (name unavailable) caught')
  })

  it('names the dismissed batter, only on a wicket', () => {
    expect(dismissal(balls[8]!)).toBe('Comets Player 2 caught')
    expect(dismissal(balls[9]!)).toBe('Comets Player 1 run out')
    expect(dismissal(balls[0]!)).toBeNull()
  })
})

describe('groupByOver', () => {
  it('groups consecutive deliveries by over, in order', () => {
    const groups = groupByOver(balls)
    expect(groups.map((group) => [group.over, group.balls.map((ball) => ball.seq)])).toEqual([
      [0, [1, 2, 3, 4, 5, 6, 7, 8]],
      [1, [9, 10, 11]],
    ])
  })

  it('starts a new group when the innings changes', () => {
    const across = [...scriptInnings(LAST_WICKET_START, LAST_WICKET_SCRIPT), ...scriptInnings(SECOND_INNINGS_START, SECOND_INNINGS_SCRIPT)]
    expect(groupByOver(across).map((group) => [group.innings, group.over])).toEqual([
      [1, 10],
      [2, 0],
    ])
  })

  it('returns nothing for no deliveries', () => {
    expect(groupByOver([])).toEqual([])
  })
})
