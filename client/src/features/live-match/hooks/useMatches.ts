import { useCallback, useEffect, useEffectEvent, useState } from 'react'
import { getMatches } from '../../../api/matches.api'
import type { Match } from '../../../api/types/match'

export type LoadMatches = (options: { signal: AbortSignal }) => Promise<Match[]>

export type MatchesState = { kind: 'loading' } | { kind: 'loaded'; matches: Match[] } | { kind: 'error'; error: unknown }

const defaultLoadMatches: LoadMatches = (options) => getMatches(options)

/**
 * GET /api/matches, once on mount and again on reload(). The request is
 * aborted on unmount and when superseded, and its late result is ignored.
 */
export function useMatches(load: LoadMatches = defaultLoadMatches): { state: MatchesState; reload: () => void } {
  const [state, setState] = useState<MatchesState>({ kind: 'loading' })
  const [request, setRequest] = useState(0)
  const loadNow = useEffectEvent((signal: AbortSignal) => load({ signal }))

  useEffect(() => {
    const controller = new AbortController()
    loadNow(controller.signal).then(
      (matches) => {
        if (!controller.signal.aborted) setState({ kind: 'loaded', matches })
      },
      (error: unknown) => {
        if (!controller.signal.aborted) setState({ kind: 'error', error })
      },
    )
    return () => controller.abort()
  }, [request])

  const reload = useCallback(() => {
    setState({ kind: 'loading' })
    setRequest((n) => n + 1)
  }, [])

  return { state, reload }
}
