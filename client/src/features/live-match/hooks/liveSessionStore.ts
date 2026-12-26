/**
 * LiveSessionStore: the bridge between React and LiveMatchSession. Framework
 * independent; one per hook instance.
 *
 * A LiveMatchSession cannot be restarted once disposed, so sessions are
 * created when React opens one (in an effect), never during render, and
 * React StrictMode's mount -> cleanup -> mount gets a fresh session the second
 * time. The first one is disposed before its deferred start() opens a socket.
 *
 * The snapshot is cached and replaced only when the session's state changes,
 * as useSyncExternalStore requires; the session's own getState() already
 * returns the same object until something changes.
 */
import type { Match } from '../../../api/types/match'
import type { LiveMatchSessionState } from '../live/session'

/** The parts of LiveMatchSession the store uses. */
export interface LiveSessionLike {
  readonly matchId: string
  start(): void
  dispose(): void
  retry(): void
  getState(): LiveMatchSessionState
  subscribe(listener: () => void): () => void
}

export type LiveSessionFactory = (match: Match) => LiveSessionLike

export interface LiveSessionSnapshot {
  /** The match the state belongs to. */
  matchId: string
  state: LiveMatchSessionState
}

interface OpenSession {
  session: LiveSessionLike
  unsubscribe: () => void
  snapshot: LiveSessionSnapshot
}

export class LiveSessionStore {
  private readonly factory: LiveSessionFactory
  private readonly listeners = new Set<() => void>()
  private current: OpenSession | null = null

  constructor(factory: LiveSessionFactory) {
    this.factory = factory
  }

  /** For useSyncExternalStore (bound, stable identity). */
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /** For useSyncExternalStore (bound, stable identity): the open session's snapshot, or null. */
  readonly getSnapshot = (): LiveSessionSnapshot | null => this.current?.snapshot ?? null

  /** Closes any open session, then creates, subscribes to and starts one for `match`. */
  open(match: Match): void {
    this.closeCurrent()
    const session = this.factory(match)
    const entry: OpenSession = { session, unsubscribe: () => {}, snapshot: { matchId: session.matchId, state: session.getState() } }
    entry.unsubscribe = session.subscribe(() => {
      // A session that is no longer the open one can never update the store.
      if (this.current !== entry) return
      const state = session.getState()
      if (state === entry.snapshot.state) return
      entry.snapshot = { matchId: session.matchId, state }
      this.emit()
    })
    this.current = entry
    session.start()
    this.emit()
  }

  /** Unsubscribes from and disposes the open session (if any). */
  close(): void {
    if (this.closeCurrent()) this.emit()
  }

  /** Asks the open session to reconnect after it stopped. */
  retry(): void {
    this.current?.session.retry()
  }

  private closeCurrent(): boolean {
    const entry = this.current
    if (entry === null) return false
    this.current = null
    entry.unsubscribe()
    entry.session.dispose()
    return true
  }

  private emit(): void {
    for (const listener of [...this.listeners]) listener()
  }
}
