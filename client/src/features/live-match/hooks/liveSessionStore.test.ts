import { describe, expect, it, vi } from 'vitest'
import { COMPLETED_MATCH, DEMO_MATCH, fakeSessionFactory } from '../../../test/fixtures/session'
import { LiveSessionStore } from './liveSessionStore'

describe('LiveSessionStore', () => {
  it('has no snapshot until a session is opened', () => {
    const { factory, sessions } = fakeSessionFactory()
    const store = new LiveSessionStore(factory)
    expect(store.getSnapshot()).toBeNull()
    expect(sessions).toHaveLength(0)
  })

  it('open creates, subscribes to and starts one session, and notifies', () => {
    const fake = fakeSessionFactory()
    const store = new LiveSessionStore(fake.factory)
    const listener = vi.fn()
    store.subscribe(listener)
    store.open(DEMO_MATCH)
    const session = fake.latest()
    expect(session).toMatchObject({ matchId: 'demo', starts: 1, listenerCount: 1 })
    expect(listener).toHaveBeenCalledTimes(1)
    expect(store.getSnapshot()).toEqual({ matchId: 'demo', state: session.getState() })
  })

  it('returns the same snapshot object until the session state changes', () => {
    const fake = fakeSessionFactory()
    const store = new LiveSessionStore(fake.factory)
    store.open(DEMO_MATCH)
    const first = store.getSnapshot()
    expect(store.getSnapshot()).toBe(first)
    fake.latest().ping()
    expect(store.getSnapshot()).toBe(first)
    fake.latest().emit({ connection: { kind: 'live' } })
    expect(store.getSnapshot()).not.toBe(first)
    expect(store.getSnapshot()!.state.connection).toEqual({ kind: 'live' })
  })

  it('notifies only on real changes', () => {
    const fake = fakeSessionFactory()
    const store = new LiveSessionStore(fake.factory)
    store.open(DEMO_MATCH)
    const listener = vi.fn()
    store.subscribe(listener)
    fake.latest().ping()
    expect(listener).not.toHaveBeenCalled()
    fake.latest().emit({ connection: { kind: 'live' } })
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('opening another match disposes and unsubscribes from the previous session', () => {
    const fake = fakeSessionFactory()
    const store = new LiveSessionStore(fake.factory)
    store.open(DEMO_MATCH)
    const first = fake.latest()
    store.open(COMPLETED_MATCH)
    expect(first).toMatchObject({ disposed: true, listenerCount: 0 })
    expect(fake.active().map((session) => session.matchId)).toEqual(['final'])
    expect(store.getSnapshot()!.matchId).toBe('final')
  })

  it('a previous session can never update the store', () => {
    const fake = fakeSessionFactory()
    const store = new LiveSessionStore(fake.factory)
    store.open(DEMO_MATCH)
    const first = fake.latest()
    store.open(COMPLETED_MATCH)
    const snapshot = store.getSnapshot()
    const listener = vi.fn()
    store.subscribe(listener)
    first.emit({ connection: { kind: 'live' } })
    expect(store.getSnapshot()).toBe(snapshot)
    expect(listener).not.toHaveBeenCalled()
  })

  it('close disposes the session, notifies once, and is idempotent', () => {
    const fake = fakeSessionFactory()
    const store = new LiveSessionStore(fake.factory)
    store.open(DEMO_MATCH)
    const listener = vi.fn()
    store.subscribe(listener)
    store.close()
    store.close()
    expect(fake.latest()).toMatchObject({ disposed: true, listenerCount: 0 })
    expect(store.getSnapshot()).toBeNull()
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('retry reaches the open session only', () => {
    const fake = fakeSessionFactory()
    const store = new LiveSessionStore(fake.factory)
    store.retry()
    store.open(DEMO_MATCH)
    store.retry()
    expect(fake.latest().retries).toBe(1)
  })

  it('unsubscribed listeners are not called', () => {
    const fake = fakeSessionFactory()
    const store = new LiveSessionStore(fake.factory)
    const listener = vi.fn()
    const unsubscribe = store.subscribe(listener)
    unsubscribe()
    store.open(DEMO_MATCH)
    expect(listener).not.toHaveBeenCalled()
  })
})
