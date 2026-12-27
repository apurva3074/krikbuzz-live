import { useEffect, useState } from 'react'
import { getHealth } from '../api/health.api'
import type { HealthResponse } from '../api/types/health'
import { StatusBadge } from '../components/ui/StatusBadge'

type HealthState = { kind: 'checking' } | { kind: 'online' } | { kind: 'offline'; reason: string }

export interface BackendStatusProps {
  /** Injectable for tests; defaults to `GET /api/health`. */
  checkHealth?: (options: { signal: AbortSignal }) => Promise<HealthResponse>
  /** Show only the coloured dot; the text stays for screen readers and as a tooltip. */
  compact?: boolean
}

/** One health check on mount, cancelled on unmount (so StrictMode's remount leaves no stray request). */
export function BackendStatus({ checkHealth = getHealth, compact = false }: BackendStatusProps) {
  const [state, setState] = useState<HealthState>({ kind: 'checking' })

  useEffect(() => {
    const controller = new AbortController()
    checkHealth({ signal: controller.signal }).then(
      () => {
        if (!controller.signal.aborted) setState({ kind: 'online' })
      },
      (error: unknown) => {
        if (controller.signal.aborted) return
        setState({ kind: 'offline', reason: error instanceof Error ? error.message : String(error) })
      },
    )
    return () => controller.abort()
  }, [checkHealth])

  return (
    <div role="status" aria-live="polite">
      {state.kind === 'checking' && <StatusBadge tone="neutral" compact={compact}>Checking server…</StatusBadge>}
      {state.kind === 'online' && <StatusBadge tone="positive" compact={compact}>Server online</StatusBadge>}
      {state.kind === 'offline' && (
        <StatusBadge tone="negative" compact={compact} title={state.reason}>
          Server unreachable
        </StatusBadge>
      )}
    </div>
  )
}
