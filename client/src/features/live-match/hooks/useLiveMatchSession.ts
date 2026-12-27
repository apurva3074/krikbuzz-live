import { useCallback, useEffect, useEffectEvent, useState, useSyncExternalStore } from 'react'
import type { Match } from '../../../api/types/match'
import { LiveMatchSession } from '../live/session'
import { type ChatListener, type CommentaryListener, type LeaderboardListener, LiveSessionStore, type LiveSessionFactory, type LiveSessionSnapshot } from './liveSessionStore'

/** The production session: the configured WebSocket base URL and the real history API. */
export const createLiveMatchSession: LiveSessionFactory = (match) => new LiveMatchSession({ match })

export interface UseLiveMatchSession {
  /** The selected match's session state; null while no match is selected or its session is not open yet. */
  snapshot: LiveSessionSnapshot | null
  /** Reconnect after the session stopped (retries exhausted, match not found, protocol error). */
  retry: () => void
  /** `leaderboard` messages of the open session (stable identity). */
  subscribeLeaderboard: (listener: LeaderboardListener) => () => void
  /** `chat` messages of the open session (stable identity). */
  subscribeChat: (listener: ChatListener) => () => void
  /** `commentary` messages of the open session (stable identity). */
  subscribeCommentary: (listener: CommentaryListener) => () => void
}

/**
 * Follows `match` live: one LiveMatchSession per selected match id, created
 * and started in an effect, disposed when the id changes or the component
 * unmounts. A new Match object with the same id (e.g. a refreshed list)
 * keeps the session.
 *
 * `factory` is read once, when the component mounts.
 */
export function useLiveMatchSession(match: Match | null, factory: LiveSessionFactory = createLiveMatchSession): UseLiveMatchSession {
  const [store] = useState(() => new LiveSessionStore(factory))
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)

  const matchId = match?.id ?? null
  // Reads the latest `match` without making its identity an effect dependency.
  const openSelected = useEffectEvent(() => {
    if (match !== null) store.open(match)
  })
  useEffect(() => {
    if (matchId === null) return
    openSelected()
    return () => store.close()
  }, [store, matchId])

  const retry = useCallback(() => store.retry(), [store])
  // Never show another match's state (e.g. in the render between a switch and its effect).
  const visible = snapshot !== null && snapshot.matchId === matchId ? snapshot : null
  return { snapshot: visible, retry, subscribeLeaderboard: store.subscribeLeaderboard, subscribeChat: store.subscribeChat, subscribeCommentary: store.subscribeCommentary }
}
