import { describe, expect, it } from 'vitest'
import { canRetry, connectionLabel, stopMessage } from './liveStatus'

const close = { code: 1006, reason: '', wasClean: false }

describe('connectionLabel', () => {
  it.each([
    [{ kind: 'idle' } as const, 'Connecting…', 'neutral'],
    [{ kind: 'connecting', since: null } as const, 'Connecting…', 'neutral'],
    [{ kind: 'syncing', since: 8 } as const, 'Synchronising…', 'neutral'],
    [{ kind: 'live' } as const, 'Live', 'positive'],
    [{ kind: 'reconnecting', attempt: 2, delayMs: 2_000, waitingForNetwork: false, lastClose: close } as const, 'Reconnecting (attempt 2)', 'negative'],
    [{ kind: 'reconnecting', attempt: 1, delayMs: 1_000, waitingForNetwork: true, lastClose: close } as const, 'Offline: waiting for the network', 'negative'],
    [{ kind: 'stopped', reason: 'retries-exhausted', lastClose: close } as const, 'Stopped', 'negative'],
  ])('%j', (status, label, tone) => {
    expect(connectionLabel(status)).toEqual({ label, tone })
  })
})

describe('stopMessage / canRetry', () => {
  it('explains a match without live data', () => {
    expect(stopMessage('match-not-found')).toMatch(/no live data yet/)
  })

  it('offers a retry for every stop except an intentional disconnect', () => {
    for (const reason of ['match-not-found', 'client-error', 'retries-exhausted', 'protocol-error'] as const) {
      expect(canRetry({ kind: 'stopped', reason, lastClose: null })).toBe(true)
    }
    expect(canRetry({ kind: 'stopped', reason: 'disconnected', lastClose: null })).toBe(false)
    expect(canRetry({ kind: 'live' })).toBe(false)
  })
})
