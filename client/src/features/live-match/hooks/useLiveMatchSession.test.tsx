import { act, render, renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { Match } from '../../../api/types/match'
import { COMPLETED_MATCH, DEMO_MATCH, demoLiveState, fakeSessionFactory } from '../../../test/fixtures/session'
import { useLiveMatchSession } from './useLiveMatchSession'

// renderHook's own StrictMode option: a StrictMode *wrapper* does not re-run the hook's effects.
describe('useLiveMatchSession', () => {
  it('creates no session without a match', () => {
    const fake = fakeSessionFactory()
    const { result } = renderHook(() => useLiveMatchSession(null, fake.factory))
    expect(result.current.snapshot).toBeNull()
    expect(fake.sessions).toHaveLength(0)
  })

  it('creates, subscribes to and starts exactly one session for the match', () => {
    const fake = fakeSessionFactory()
    const { result } = renderHook(() => useLiveMatchSession(DEMO_MATCH, fake.factory))
    expect(fake.sessions).toHaveLength(1)
    expect(fake.latest()).toMatchObject({ matchId: 'demo', starts: 1, listenerCount: 1, disposed: false })
    expect(result.current.snapshot).toEqual({ matchId: 'demo', state: fake.latest().getState() })
  })

  it('re-renders with each new session state', () => {
    const fake = fakeSessionFactory()
    const { result } = renderHook(() => useLiveMatchSession(DEMO_MATCH, fake.factory))
    const live = demoLiveState()
    act(() => fake.latest().emit({ live, connection: { kind: 'live' } }))
    expect(result.current.snapshot!.state.live).toBe(live)
    expect(result.current.snapshot!.state.connection).toEqual({ kind: 'live' })
  })

  it('does not re-render when the session notifies without a change', () => {
    const fake = fakeSessionFactory()
    let renders = 0
    renderHook(() => {
      renders += 1
      return useLiveMatchSession(DEMO_MATCH, fake.factory)
    })
    const before = renders
    act(() => fake.latest().ping())
    expect(renders).toBe(before)
  })

  it('keeps the session when re-rendered with the same match, even as a new object', () => {
    const fake = fakeSessionFactory()
    const { rerender } = renderHook(({ match }: { match: Match }) => useLiveMatchSession(match, fake.factory), { initialProps: { match: DEMO_MATCH } })
    rerender({ match: DEMO_MATCH })
    rerender({ match: { ...DEMO_MATCH, teams: [...DEMO_MATCH.teams] } })
    expect(fake.sessions).toHaveLength(1)
    expect(fake.latest().disposed).toBe(false)
  })

  it('switching matches disposes the old session and follows the new one', () => {
    const fake = fakeSessionFactory()
    const { result, rerender } = renderHook(({ match }: { match: Match | null }) => useLiveMatchSession(match, fake.factory), {
      initialProps: { match: DEMO_MATCH as Match | null },
    })
    const first = fake.latest()
    rerender({ match: COMPLETED_MATCH })
    expect(first).toMatchObject({ disposed: true, listenerCount: 0 })
    expect(fake.active().map((session) => session.matchId)).toEqual(['final'])
    expect(result.current.snapshot!.matchId).toBe('final')
  })

  it('ignores the old session after a switch: no stale updates', () => {
    const fake = fakeSessionFactory()
    const { result, rerender } = renderHook(({ match }: { match: Match }) => useLiveMatchSession(match, fake.factory), { initialProps: { match: DEMO_MATCH } })
    const first = fake.latest()
    rerender({ match: COMPLETED_MATCH })
    const snapshot = result.current.snapshot
    act(() => first.emit({ live: demoLiveState(), connection: { kind: 'live' } }))
    expect(result.current.snapshot).toBe(snapshot)
    expect(result.current.snapshot!.matchId).toBe('final')
  })

  it('deselecting the match disposes its session', () => {
    const fake = fakeSessionFactory()
    const { result, rerender } = renderHook(({ match }: { match: Match | null }) => useLiveMatchSession(match, fake.factory), {
      initialProps: { match: DEMO_MATCH as Match | null },
    })
    rerender({ match: null })
    expect(fake.latest().disposed).toBe(true)
    expect(result.current.snapshot).toBeNull()
  })

  it('unmounting disposes and unsubscribes; later notifications are harmless', () => {
    const fake = fakeSessionFactory()
    const { unmount } = renderHook(() => useLiveMatchSession(DEMO_MATCH, fake.factory))
    unmount()
    expect(fake.latest()).toMatchObject({ disposed: true, listenerCount: 0 })
    expect(() => fake.latest().emit({ connection: { kind: 'live' } })).not.toThrow()
  })

  it('StrictMode: the first session is disposed by the effect re-run; exactly one stays active', () => {
    const fake = fakeSessionFactory()
    const { result } = renderHook(() => useLiveMatchSession(DEMO_MATCH, fake.factory), { reactStrictMode: true })
    expect(fake.sessions).toHaveLength(2)
    expect(fake.sessions[0]).toMatchObject({ disposed: true, listenerCount: 0 })
    expect(fake.active()).toEqual([fake.sessions[1]])
    expect(fake.sessions[1]).toMatchObject({ starts: 1, listenerCount: 1 })
    act(() => fake.sessions[1]!.emit({ connection: { kind: 'live' } }))
    expect(result.current.snapshot!.state.connection).toEqual({ kind: 'live' })
  })

  it('StrictMode: a switch still leaves exactly one active session', () => {
    const fake = fakeSessionFactory()
    const { rerender } = renderHook(({ match }: { match: Match }) => useLiveMatchSession(match, fake.factory), {
      initialProps: { match: DEMO_MATCH },
      reactStrictMode: true,
    })
    rerender({ match: COMPLETED_MATCH })
    expect(fake.active().map((session) => session.matchId)).toEqual(['final'])
  })

  it('two components follow their matches independently', () => {
    const fake = fakeSessionFactory()
    function Follower({ match }: { match: Match }) {
      const { snapshot } = useLiveMatchSession(match, fake.factory)
      return <p>{snapshot?.matchId}</p>
    }
    function Both({ showDemo }: { showDemo: boolean }) {
      return (
        <>
          {showDemo && <Follower match={DEMO_MATCH} />}
          <Follower match={COMPLETED_MATCH} />
        </>
      )
    }
    const { rerender } = render(<Both showDemo />)
    expect(fake.active().map((session) => session.matchId).sort()).toEqual(['demo', 'final'])
    rerender(<Both showDemo={false} />)
    expect(fake.active().map((session) => session.matchId)).toEqual(['final'])
    expect(fake.sessions.find((session) => session.matchId === 'final')!.listenerCount).toBe(1)
  })

  it('retry reaches the open session', () => {
    const fake = fakeSessionFactory()
    const { result } = renderHook(() => useLiveMatchSession(DEMO_MATCH, fake.factory))
    act(() => result.current.retry())
    expect(fake.latest().retries).toBe(1)
  })
})
