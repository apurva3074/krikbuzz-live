/** Test doubles for the predictions feature. */
import { vi } from 'vitest'
import type { LeaderboardListener } from '../../features/live-match/hooks/liveSessionStore'
import type { LeaderboardMessage } from '../../features/live-match/live/protocol'
import type { PredictionsApi } from '../../features/predictions/predictions.api'
import type { Leaderboard, MyPredictions, Prediction } from '../../features/predictions/predictions.types'

export function prediction(overrides: Partial<Prediction> = {}): Prediction {
  return {
    id: `p-${overrides.innings ?? 1}-${overrides.over ?? 1}-${overrides.loopNo ?? 1}`,
    matchId: 'demo',
    loopNo: 1,
    innings: 1,
    over: 1,
    bucket: '6-10',
    status: 'PENDING',
    points: 0,
    actualRuns: null,
    createdAt: '2026-12-27T09:00:00.000Z',
    settledAt: null,
    ...overrides,
  }
}

export const leaderboard = (asOfSeq: number, entries: Leaderboard['entries'] = []): Leaderboard => ({ matchId: 'demo', asOfSeq, entries })

export function leaderboardMessage(asOfSeq: number, entries: Leaderboard['entries'], seq = asOfSeq): LeaderboardMessage {
  return { type: 'leaderboard', matchId: 'demo', seq, asOfSeq, entries }
}

export function fakePredictionsApi(initial: { mine?: Prediction[]; board?: Leaderboard; currentLoopNo?: number } = {}) {
  const state = { mine: initial.mine ?? [], board: initial.board ?? leaderboard(8), currentLoopNo: initial.currentLoopNo ?? 1 }
  const api = {
    state,
    submit: vi.fn<PredictionsApi['submit']>(async (_matchId, request) => {
      const created = prediction({ ...request, loopNo: state.currentLoopNo })
      state.mine = [created, ...state.mine]
      return created
    }),
    mine: vi.fn<PredictionsApi['mine']>(async (): Promise<MyPredictions> => ({ matchId: 'demo', currentLoopNo: state.currentLoopNo, predictions: state.mine })),
    leaderboard: vi.fn<PredictionsApi['leaderboard']>(async () => state.board),
  }
  return api
}

/** A subscribeLeaderboard whose messages the test emits. */
export function leaderboardChannel() {
  const listeners = new Set<LeaderboardListener>()
  return {
    subscribe: (listener: LeaderboardListener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    emit: (message: LeaderboardMessage) => {
      for (const listener of [...listeners]) listener(message)
    },
    get size() {
      return listeners.size
    },
  }
}
