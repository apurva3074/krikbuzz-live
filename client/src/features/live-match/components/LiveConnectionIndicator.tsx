import { StatusBadge } from '../../../components/ui/StatusBadge'
import type { LiveMatchSessionState } from '../live/session'
import { liveIndicator } from './liveStatus'

/** The session's live status as an announced badge (green only when live and in sync). */
export function LiveConnectionIndicator({ state }: { state: LiveMatchSessionState | null }) {
  const { label, tone } = liveIndicator(state)
  return (
    <div role="status" aria-live="polite">
      <StatusBadge tone={tone}>{label}</StatusBadge>
    </div>
  )
}
