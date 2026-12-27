import { useCallback, useEffect, useEffectEvent, useState } from 'react'
import { getMatches } from '../../api/matches.api'
import type { Match } from '../../api/types/match'

export type LoadMatches = (options: { signal: AbortSignal }) => Promise<Match[]>

export type MatchListState =
  | { kind: 'loading' }
  | { kind: 'error' }
  /** `stale`: the latest refresh failed, so these are the last matches that loaded. */
  | { kind: 'ready'; matches: Match[]; stale: boolean }

/** How often the dashboard re-reads the list (one SQL statement on the server). */
export const DEFAULT_REFRESH_MS = 15_000

const defaultLoad: LoadMatches = (options) => getMatches(options)

/**
 * GET /api/matches on mount, then quietly every `refreshMs` while the page
 * is visible (and at once when it becomes visible again), so the dashboard's
 * scores move without a live socket per match. A failed refresh keeps the
 * matches already shown; only a failed first load is an error. Requests are
 * aborted on unmount and when superseded.
 */
export function useMatchList(load: LoadMatches = defaultLoad, refreshMs: number = DEFAULT_REFRESH_MS) {
  const [state, setState] = useState<MatchListState>({ kind: 'loading' })
  const [request, setRequest] = useState(0)
  const loadNow = useEffectEvent((signal: AbortSignal) => load({ signal }))

  useEffect(() => {
    const controller = new AbortController()
    loadNow(controller.signal).then(
      (matches) => {
        if (!controller.signal.aborted) setState({ kind: 'ready', matches, stale: false })
      },
      () => {
        if (!controller.signal.aborted) setState((s) => (s.kind === 'ready' ? { ...s, stale: true } : { kind: 'error' }))
      },
    )
    return () => controller.abort()
  }, [request])

  useEffect(() => {
    if (refreshMs <= 0) return
    const refresh = () => {
      if (document.visibilityState !== 'hidden') setRequest((n) => n + 1)
    }
    const timer = window.setInterval(refresh, refreshMs)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [refreshMs])

  /** After a failed first load: show loading and try again. */
  const retry = useCallback(() => {
    setState({ kind: 'loading' })
    setRequest((n) => n + 1)
  }, [])

  /** Re-read the list now, keeping what is shown until it arrives. */
  const refresh = useCallback(() => setRequest((n) => n + 1), [])

  return { state, retry, refresh }
}
