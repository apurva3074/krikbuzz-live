/** Plain-language descriptions of the session's states, for the integration UI. */
import type { StatusTone } from '../../../components/ui/StatusBadge'
import type { ConnectionStatus, StopReason } from '../live/connection'
import type { LiveMatchSessionState } from '../live/session'

const STOP_MESSAGES: Record<StopReason, string> = {
  disconnected: 'Disconnected.',
  'match-not-found': 'This match has no live data yet (it may not have started).',
  'client-error': 'The live connection was refused by the server.',
  'retries-exhausted': 'The live connection could not be restored.',
  'protocol-error': 'Live data from the server could not be read.',
}

export function connectionLabel(status: ConnectionStatus): { label: string; tone: StatusTone } {
  switch (status.kind) {
    case 'idle':
    case 'connecting':
      return { label: 'Connecting…', tone: 'neutral' }
    case 'syncing':
      return { label: 'Synchronising…', tone: 'neutral' }
    case 'live':
      return { label: 'Live', tone: 'positive' }
    case 'reconnecting':
      return status.waitingForNetwork
        ? { label: 'Offline: waiting for the network', tone: 'negative' }
        : { label: `Reconnecting (attempt ${status.attempt})`, tone: 'negative' }
    case 'stopped':
      return { label: 'Stopped', tone: 'negative' }
  }
}

/**
 * The scoreboard's live indicator. Green "Live" only when the socket is
 * live, the state is hydrated and in sync, and no recovery is pending or
 * failed: a gap or an unverified frame shows as catching up / checking.
 */
export function liveIndicator(state: LiveMatchSessionState | null): { label: string; tone: StatusTone } {
  if (state === null) return { label: 'Connecting…', tone: 'neutral' }
  const { connection, recovery, live } = state
  if (connection.kind === 'stopped' || recovery.kind === 'failed') return { label: 'Stopped', tone: 'negative' }
  if (connection.kind === 'reconnecting') {
    return connection.waitingForNetwork
      ? { label: 'Offline', tone: 'negative' }
      : { label: `Reconnecting (attempt ${connection.attempt})`, tone: 'warning' }
  }
  if (connection.kind !== 'live') return connectionLabel(connection)
  if (live.phase !== 'live') return { label: 'Synchronising…', tone: 'neutral' }
  if (live.live.sync.kind === 'gap' || recovery.kind === 'fetching' || recovery.kind === 'waiting') return { label: 'Catching up', tone: 'warning' }
  if (recovery.kind === 'verifying') return { label: 'Checking for missed deliveries', tone: 'warning' }
  return { label: 'Live', tone: 'positive' }
}

export function stopMessage(reason: StopReason): string {
  return STOP_MESSAGES[reason]
}

/** Whether a stopped connection is worth retrying from the UI. */
export function canRetry(status: ConnectionStatus): boolean {
  return status.kind === 'stopped' && status.reason !== 'disconnected'
}
