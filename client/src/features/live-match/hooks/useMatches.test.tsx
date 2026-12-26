import { act, renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../../api/http'
import type { Match } from '../../../api/types/match'
import { COMPLETED_MATCH, DEMO_MATCH } from '../../../test/fixtures/session'
import { useMatches, type LoadMatches } from './useMatches'

function controllable() {
  const calls: { signal: AbortSignal; resolve: (matches: Match[]) => void; reject: (error: unknown) => void }[] = []
  const load = vi.fn<LoadMatches>(({ signal }) => new Promise((resolve, reject) => calls.push({ signal, resolve, reject })))
  return { load, calls }
}

describe('useMatches', () => {
  it('starts loading, then holds the matches', async () => {
    const { load, calls } = controllable()
    const { result } = renderHook(() => useMatches(load))
    expect(result.current.state).toEqual({ kind: 'loading' })
    await act(async () => calls[0]!.resolve([DEMO_MATCH, COMPLETED_MATCH]))
    expect(result.current.state).toEqual({ kind: 'loaded', matches: [DEMO_MATCH, COMPLETED_MATCH] })
  })

  it('reports an empty list as loaded, not as an error', async () => {
    const { load, calls } = controllable()
    const { result } = renderHook(() => useMatches(load))
    await act(async () => calls[0]!.resolve([]))
    expect(result.current.state).toEqual({ kind: 'loaded', matches: [] })
  })

  it('reports an API error', async () => {
    const { load, calls } = controllable()
    const { result } = renderHook(() => useMatches(load))
    const error = new ApiError({ kind: 'http', status: 503, message: 'busy', retryable: true })
    await act(async () => calls[0]!.reject(error))
    expect(result.current.state).toEqual({ kind: 'error', error })
  })

  it('aborts the request on unmount and ignores its late result', async () => {
    const { load, calls } = controllable()
    const { result, unmount } = renderHook(() => useMatches(load))
    unmount()
    expect(calls[0]!.signal.aborted).toBe(true)
    await act(async () => calls[0]!.resolve([DEMO_MATCH]))
    expect(result.current.state).toEqual({ kind: 'loading' })
  })

  it('reload loads again; the superseded request is aborted', async () => {
    const { load, calls } = controllable()
    const { result } = renderHook(() => useMatches(load))
    await act(async () => calls[0]!.reject(new TypeError('Failed to fetch')))
    act(() => result.current.reload())
    expect(result.current.state).toEqual({ kind: 'loading' })
    expect(calls).toHaveLength(2)
    await act(async () => calls[1]!.resolve([DEMO_MATCH]))
    expect(result.current.state).toEqual({ kind: 'loaded', matches: [DEMO_MATCH] })
  })

  it('StrictMode: the first request is aborted and only the second is used', async () => {
    const { load, calls } = controllable()
    const { result } = renderHook(() => useMatches(load), { reactStrictMode: true })
    expect(calls).toHaveLength(2)
    expect(calls[0]!.signal.aborted).toBe(true)
    await act(async () => calls[0]!.resolve([COMPLETED_MATCH]))
    expect(result.current.state).toEqual({ kind: 'loading' })
    await act(async () => calls[1]!.resolve([DEMO_MATCH]))
    await waitFor(() => expect(result.current.state).toEqual({ kind: 'loaded', matches: [DEMO_MATCH] }))
  })
})
