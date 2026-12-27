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
import type { ChatEvent, CommentaryEvent, LeaderboardMessage } from '../live/protocol'
import type { LiveMatchSessionState } from '../live/session'

/** The parts of LiveMatchSession the store uses. */
export interface LiveSessionLike {
  readonly matchId: string
  start(): void
  dispose(): void
  retry(): void
  getState(): LiveMatchSessionState
  subscribe(listener: () => void): () => void
  /** `leaderboard` messages of this session (optional: test doubles may omit it). */
  subscribeLeaderboard?(listener: (message: LeaderboardMessage) => void): () => void
  /** `chat` messages of this session (optional: test doubles may omit it). */
  subscribeChat?(listener: (event: ChatEvent) => void): () => void
  /** `commentary` messages of this session (optional: test doubles may omit it). */
  subscribeCommentary?(listener: (event: CommentaryEvent) => void): () => void
}

export type LeaderboardListener = (message: LeaderboardMessage) => void
export type ChatListener = (event: ChatEvent) => void
export type CommentaryListener = (event: CommentaryEvent) => void

export type LiveSessionFactory = (match: Match) => LiveSessionLike

export interface LiveSessionSnapshot {
  /** The match the state belongs to. */
  matchId: string
  state: LiveMatchSessionState
}

interface OpenSession {
  session: LiveSessionLike
  unsubscribe: () => void
  unsubscribeLeaderboard: () => void
  unsubscribeChat: () => void
  unsubscribeCommentary: () => void
  snapshot: LiveSessionSnapshot
}

export class LiveSessionStore {
  private readonly factory: LiveSessionFactory
  private readonly listeners = new Set<() => void>()
  private readonly leaderboardListeners = new Set<LeaderboardListener>()
  private readonly chatListeners = new Set<ChatListener>()
  private readonly commentaryListeners = new Set<CommentaryListener>()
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

  /**
   * Leaderboard messages of whichever session is open (bound, stable
   * identity). Only the open session's messages arrive, with its match id.
   */
  readonly subscribeLeaderboard = (listener: LeaderboardListener): (() => void) => {
    this.leaderboardListeners.add(listener)
    return () => {
      this.leaderboardListeners.delete(listener)
    }
  }

  /** Chat messages of whichever session is open (bound, stable identity), with its match id only. */
  readonly subscribeChat = (listener: ChatListener): (() => void) => {
    this.chatListeners.add(listener)
    return () => {
      this.chatListeners.delete(listener)
    }
  }

  /** Commentary lines of whichever session is open (bound, stable identity), with its match id only. */
  readonly subscribeCommentary = (listener: CommentaryListener): (() => void) => {
    this.commentaryListeners.add(listener)
    return () => {
      this.commentaryListeners.delete(listener)
    }
  }

  /** For useSyncExternalStore (bound, stable identity): the open session's snapshot, or null. */
  readonly getSnapshot = (): LiveSessionSnapshot | null => this.current?.snapshot ?? null

  /** Closes any open session, then creates, subscribes to and starts one for `match`. */
  open(match: Match): void {
    this.closeCurrent()
    const session = this.factory(match)
    const entry: OpenSession = {
      session,
      unsubscribe: () => {},
      unsubscribeLeaderboard: () => {},
      unsubscribeChat: () => {},
      unsubscribeCommentary: () => {},
      snapshot: { matchId: session.matchId, state: session.getState() },
    }
    entry.unsubscribe = session.subscribe(() => {
      // A session that is no longer the open one can never update the store.
      if (this.current !== entry) return
      const state = session.getState()
      if (state === entry.snapshot.state) return
      entry.snapshot = { matchId: session.matchId, state }
      this.emit()
    })
    entry.unsubscribeLeaderboard =
      session.subscribeLeaderboard?.((message) => {
        if (this.current !== entry || message.matchId !== session.matchId) return
        for (const listener of [...this.leaderboardListeners]) listener(message)
      }) ?? (() => {})
    entry.unsubscribeChat =
      session.subscribeChat?.((event) => {
        if (this.current !== entry || event.matchId !== session.matchId) return
        for (const listener of [...this.chatListeners]) listener(event)
      }) ?? (() => {})
    entry.unsubscribeCommentary =
      session.subscribeCommentary?.((event) => {
        if (this.current !== entry || event.matchId !== session.matchId) return
        for (const listener of [...this.commentaryListeners]) listener(event)
      }) ?? (() => {})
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
    entry.unsubscribeLeaderboard()
    entry.unsubscribeChat()
    entry.unsubscribeCommentary()
    entry.session.dispose()
    return true
  }

  private emit(): void {
    for (const listener of [...this.listeners]) listener()
  }
}
