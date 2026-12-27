/**
 * Test-only stand-ins for LiveMatchSession: a controllable fake session, a
 * recording factory, and session states built with the real reducer.
 */
import { parseMatch } from '../../api/matches.parse'
import type { Match } from '../../api/types/match'
import type { LiveSessionLike } from '../../features/live-match/hooks/liveSessionStore'
import type { LiveMatchSessionState } from '../../features/live-match/live/session'
import type { LiveMatchState } from '../../features/live-match/state/liveMatch.types'
import { initialLiveMatchState, liveMatchReducer } from '../../features/live-match/state/liveMatchReducer'
import { summaryFromSnapshot } from '../../features/live-match/state/snapshot'
import { openingBalls } from './innings'
import { READY_AFTER_OPENING_OVER } from './live'
import { matchPayload, unscoredMatchPayload } from './matches'

/** The demo match (LIVE, team 1 batting), an upcoming match without a score, and a completed one. */
export const DEMO_MATCH: Match = parseMatch(matchPayload(), 'demo')
export const UPCOMING_MATCH: Match = parseMatch(unscoredMatchPayload(), 'upcoming')
export const COMPLETED_MATCH: Match = parseMatch(matchPayload({ id: 'final', name: 'Cup Final', status: 'COMPLETED' }), 'final')
/** A second live match (same id and name as COMPLETED_MATCH), for switching between followed matches. */
export const SECOND_LIVE_MATCH: Match = parseMatch(matchPayload({ id: 'final', name: 'Cup Final', status: 'LIVE' }), 'final')

export function sessionState(patch: Partial<LiveMatchSessionState> = {}): LiveMatchSessionState {
  return {
    live: initialLiveMatchState,
    connection: { kind: 'connecting', since: null },
    history: { kind: 'idle' },
    recovery: { kind: 'idle' },
    lastProtocolError: null,
    ...patch,
  }
}

/** The demo match hydrated by the real reducer from the ready after ball 8 (12/0 after one over). */
export function demoLiveState(): LiveMatchState {
  const hydrated = liveMatchReducer(initialLiveMatchState, {
    type: 'hydrate',
    match: summaryFromSnapshot(DEMO_MATCH, READY_AFTER_OPENING_OVER),
    history: { since: 0, balls: openingBalls().slice(0, 8) },
  })
  return liveMatchReducer(hydrated, { type: 'snapshot', ready: READY_AFTER_OPENING_OVER })
}

export class FakeLiveSession implements LiveSessionLike {
  readonly matchId: string
  readonly match: Match
  starts = 0
  disposed = false
  retries = 0
  private state: LiveMatchSessionState
  private readonly listeners = new Set<() => void>()

  constructor(match: Match, state: LiveMatchSessionState = sessionState()) {
    this.match = match
    this.matchId = match.id
    this.state = state
  }

  get listenerCount(): number {
    return this.listeners.size
  }

  start(): void {
    this.starts += 1
  }

  dispose(): void {
    this.disposed = true
  }

  retry(): void {
    this.retries += 1
  }

  getState(): LiveMatchSessionState {
    return this.state
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** Changes the state and notifies, like the real session. */
  emit(patch: Partial<LiveMatchSessionState>): void {
    this.state = { ...this.state, ...patch }
    for (const listener of [...this.listeners]) listener()
  }

  /** Notifies without changing the state. */
  ping(): void {
    for (const listener of [...this.listeners]) listener()
  }
}

export function fakeSessionFactory() {
  const sessions: FakeLiveSession[] = []
  return {
    sessions,
    factory: (match: Match) => {
      const session = new FakeLiveSession(match)
      sessions.push(session)
      return session
    },
    /** Sessions not disposed yet. */
    active: () => sessions.filter((session) => !session.disposed),
    latest: () => {
      const session = sessions.at(-1)
      if (session === undefined) throw new Error('no session was created')
      return session
    },
  }
}
