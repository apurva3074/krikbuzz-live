/**
 * The live match reducer (for React's useReducer). Pure and synchronous: no
 * network, timers or retries. A rejected or ignored action keeps the live
 * data unchanged; when nothing at all changes, the same state object is
 * returned.
 *
 * Sequence rules for a ball (seq vs cursor, the last applied seq):
 * - another match's ball: rejected (`wrong-match`).
 * - seq <= cursor: a duplicate; ignored.
 * - seq === cursor + 1: applied.
 * - seq > cursor + 1: a gap; not applied, and `sync` becomes `gap`. Balls
 *   are never buffered or reordered here: the missing ones, and any newer
 *   ones already seen, come back through `recover` with
 *   getBallHistory(matchId, { since: cursor }).
 * - data that fails validation: rejected (`invalid-event`), cursor unchanged,
 *   so the next valid ball after it shows up as a gap.
 * Before hydration, balls and recoveries are ignored (there is nothing to
 * apply them to; the history fetched for hydration covers them).
 *
 * WebSocket protocol messages:
 * - `snapshot` (`ready`): applied only when its lastSeq is the cursor;
 *   otherwise rejected (`snapshot-mismatch`): the caller re-hydrates.
 * - `resumed`: a replay that ended past the cursor marks a gap.
 * - `seen`: a ball that arrived invalid but with a readable seq; a seq
 *   ahead of the cursor marks a gap, exactly like an early ball.
 */
import { parseBallEvent } from '../../../api/matches.parse'
import { applyBall, markSeen } from './applyBall'
import { hydrateLiveMatch } from './hydrate'
import { applyResumed, applySnapshot } from './snapshot'
import type { LiveMatch, LiveMatchAction, LiveMatchState, Rejection } from './liveMatch.types'

export const initialLiveMatchState: LiveMatchState = { phase: 'empty' }

type LivePhase = Extract<LiveMatchState, { phase: 'live' }>

function reject(state: LivePhase, rejection: Rejection): LiveMatchState {
  return { ...state, lastRejection: rejection }
}

function withLive(state: LivePhase, live: LiveMatch): LiveMatchState {
  return live === state.live ? state : { ...state, live, lastRejection: null }
}

export function liveMatchReducer(state: LiveMatchState, action: LiveMatchAction): LiveMatchState {
  switch (action.type) {
    case 'hydrate': {
      const result = hydrateLiveMatch(action.match, action.history)
      return result.ok ? { phase: 'live', live: result.live, lastRejection: null } : { phase: 'hydration-failed', error: result.error }
    }

    case 'ball': {
      if (state.phase !== 'live') return state
      let ball
      try {
        ball = parseBallEvent(action.event, 'event')
      } catch (error) {
        return reject(state, { kind: 'invalid-event', reason: error instanceof Error ? error.message : String(error) })
      }
      const { live, outcome } = applyBall(state.live, ball)
      if (outcome.kind === 'wrong-match') return reject(state, { kind: 'wrong-match', matchId: ball.matchId })
      return withLive(state, live)
    }

    case 'recover': {
      if (state.phase !== 'live') return state
      const { since, balls } = action.history
      // A history from after the cursor would leave the balls in between missing.
      if (!Number.isInteger(since) || since < 0 || since > state.live.cursor) {
        return reject(state, { kind: 'recovery-mismatch', since, cursor: state.live.cursor })
      }
      let live = state.live
      for (const ball of balls) {
        const result = applyBall(live, ball)
        // Never apply part of another match's history.
        if (result.outcome.kind === 'wrong-match') return reject(state, { kind: 'wrong-match', matchId: ball.matchId })
        live = result.live
      }
      return withLive(state, live)
    }

    case 'snapshot': {
      if (state.phase !== 'live') return state
      const { live, outcome } = applySnapshot(state.live, action.ready)
      if (outcome.kind === 'wrong-match') return reject(state, { kind: 'wrong-match', matchId: action.ready.matchId })
      if (outcome.kind === 'mismatch') return reject(state, { kind: 'snapshot-mismatch', lastSeq: action.ready.lastSeq, cursor: state.live.cursor })
      return withLive(state, live)
    }

    case 'seen': {
      if (state.phase !== 'live' || !Number.isSafeInteger(action.seq)) return state
      const live = markSeen(state.live, action.seq)
      return live === state.live ? state : { ...state, live }
    }

    case 'resumed': {
      if (state.phase !== 'live') return state
      const { live, outcome } = applyResumed(state.live, action.resumed)
      if (outcome.kind === 'wrong-match') return reject(state, { kind: 'wrong-match', matchId: action.resumed.matchId })
      return live === state.live ? state : { ...state, live }
    }
  }
}
