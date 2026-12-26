import { describe, expect, it } from 'vitest'
import { formatOvers } from './format'

describe('formatOvers', () => {
  it.each([
    [0, '0.0'],
    [1, '0.1'],
    [5, '0.5'],
    [6, '1.0'],
    [38, '6.2'],
    [120, '20.0'],
  ])('formats %i legal balls as %s', (legalBalls, expected) => {
    expect(formatOvers(legalBalls)).toBe(expected)
  })

  it.each([-1, 1.5, Number.NaN])('rejects %s', (legalBalls) => {
    expect(() => formatOvers(legalBalls)).toThrow(RangeError)
  })
})
