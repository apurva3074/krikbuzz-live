import { describe, expect, it } from 'vitest'
import { demoLiveState, sessionState } from '../../../test/fixtures/session'
import type { LiveMatchSessionState } from '../live/session'
import type { LiveMatchState } from '../state/liveMatch.types'
import { liveIndicator } from './liveStatus'

const close = { code: 1006, reason: '', wasClean: false }

function withGap(state: LiveMatchState): LiveMatchState {
  if (state.phase !== 'live') throw new Error('expected live')
  return { ...state, live: { ...state.live, sync: { kind: 'gap', missingFromSeq: 9, latestSeenSeq: 11 } } }
}

const liveAndSynced = (patch: Partial<LiveMatchSessionState> = {}) => sessionState({ live: demoLiveState(), connection: { kind: 'live' }, ...patch })

describe('liveIndicator', () => {
  it('is Connecting before a session exists', () => {
    expect(liveIndicator(null)).toEqual({ label: 'Connecting…', tone: 'neutral' })
  })

  it('is green Live only when live, hydrated and in sync', () => {
    expect(liveIndicator(liveAndSynced())).toEqual({ label: 'Live', tone: 'positive' })
  })

  it.each([
    ['connecting', sessionState(), 'Connecting…', 'neutral'],
    ['syncing', sessionState({ connection: { kind: 'syncing', since: 8 } }), 'Synchronising…', 'neutral'],
    ['live socket, state still hydrating', sessionState({ connection: { kind: 'live' } }), 'Synchronising…', 'neutral'],
    ['a sequence gap', liveAndSynced({ live: withGap(demoLiveState()) }), 'Catching up', 'warning'],
    ['a recovery request', liveAndSynced({ recovery: { kind: 'fetching', since: 8 } }), 'Catching up', 'warning'],
    ['a recovery waiting to retry', liveAndSynced({ recovery: { kind: 'waiting', mode: 'gap', delayMs: 500, failures: 1, lastError: null } }), 'Catching up', 'warning'],
    ['a verification', liveAndSynced({ recovery: { kind: 'verifying', since: 8 } }), 'Checking for missed deliveries', 'warning'],
    ['reconnecting', liveAndSynced({ connection: { kind: 'reconnecting', attempt: 2, delayMs: 2_000, waitingForNetwork: false, lastClose: close } }), 'Reconnecting (attempt 2)', 'warning'],
    ['offline', liveAndSynced({ connection: { kind: 'reconnecting', attempt: 1, delayMs: 1_000, waitingForNetwork: true, lastClose: close } }), 'Offline', 'negative'],
    ['stopped', liveAndSynced({ connection: { kind: 'stopped', reason: 'retries-exhausted', lastClose: close } }), 'Stopped', 'negative'],
    ['a failed recovery', liveAndSynced({ recovery: { kind: 'failed', error: new Error('unreadable') } }), 'Stopped', 'negative'],
  ] as const)('%s -> %s', (_label, state, label, tone) => {
    expect(liveIndicator(state)).toEqual({ label, tone })
  })

  it('never shows green while stopped or with a gap, whatever else holds', () => {
    const stopped = liveAndSynced({ connection: { kind: 'stopped', reason: 'protocol-error', lastClose: null } })
    const gap = liveAndSynced({ live: withGap(demoLiveState()) })
    expect(liveIndicator(stopped).tone).not.toBe('positive')
    expect(liveIndicator(gap).tone).not.toBe('positive')
  })
})
