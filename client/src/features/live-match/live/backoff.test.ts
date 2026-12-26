import { describe, expect, it } from 'vitest'
import { backoffDelay, DEFAULT_RECONNECT_POLICY } from './backoff'

const policy = DEFAULT_RECONNECT_POLICY

describe('backoffDelay', () => {
  it('doubles the cap from 1 s up to 30 s (random = 1 gives the cap)', () => {
    expect([0, 1, 2, 3, 4, 5, 6, 20].map((attempt) => backoffDelay(attempt, policy, () => 1))).toEqual([
      1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000, 30_000,
    ])
  })

  it('never goes below the minimum delay (random = 0)', () => {
    expect([0, 3, 10].map((attempt) => backoffDelay(attempt, policy, () => 0))).toEqual([250, 250, 250])
  })

  it('spreads delays across the whole range (full jitter)', () => {
    expect(backoffDelay(3, policy, () => 0.5)).toBe(250 + 0.5 * (8_000 - 250))
  })

  it('waits at least the requested minimum, such as Retry-After', () => {
    expect(backoffDelay(0, policy, () => 0, 5_000)).toBe(5_000)
    expect(backoffDelay(5, policy, () => 1, 5_000)).toBe(30_000)
  })

  it('handles a cap below the minimum delay', () => {
    expect(backoffDelay(0, { ...policy, initialDelayMs: 100 }, () => 0.5)).toBe(100)
  })

  it('stays finite for huge attempt numbers', () => {
    expect(backoffDelay(10_000, policy, () => 1)).toBe(30_000)
  })
})
