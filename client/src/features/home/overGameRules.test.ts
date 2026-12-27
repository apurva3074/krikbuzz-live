import { describe, expect, it } from 'vitest'
import { gameMessage, INITIAL_GAME, isPlaying, overTotal, pickRange, points } from './overGameRules'

describe('the hero prediction game', () => {
  it('starts on a finished over and invites a pick', () => {
    expect(overTotal(INITIAL_GAME)).toBe(8)
    expect(gameMessage(INITIAL_GAME)).toEqual({ head: 'How many runs off the next over?', sub: 'Try one here. The last over went for 8.' })
  })

  it('plays the next over ball by ball after a pick, ignoring picks meanwhile', () => {
    const started = pickRange(INITIAL_GAME, 2, false)
    expect(started).toEqual({ over: 1, shown: 0, pick: 2 })
    expect(isPlaying(started)).toBe(true)
    expect(gameMessage(started).head).toBe('Here comes the over')
    expect(pickRange(started, 0, false)).toBe(started)

    const twoBalls = { ...started, shown: 2 }
    expect(gameMessage(twoBalls)).toEqual({ head: '6 runs off 2 balls', sub: 'You called 11+.' })
  })

  it('scores the pick like the server: 10 for the right range, 3 next to it, 0 otherwise', () => {
    // Over 1 goes for 14 (11+).
    expect(points({ over: 1, shown: 6, pick: 2 })).toBe(10)
    expect(points({ over: 1, shown: 6, pick: 1 })).toBe(3)
    expect(points({ over: 1, shown: 6, pick: 0 })).toBe(0)
    expect(gameMessage({ over: 1, shown: 6, pick: 2 })).toEqual({ head: 'You called it. 10 points!', sub: 'The over went for 14. Pick again for the next one.' })
  })

  it('shows the whole over at once when motion is reduced', () => {
    expect(pickRange(INITIAL_GAME, 1, true)).toEqual({ over: 1, shown: 6, pick: 1 })
  })
})
