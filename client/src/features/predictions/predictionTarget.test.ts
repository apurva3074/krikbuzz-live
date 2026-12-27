import { describe, expect, it } from 'vitest'
import { openingBalls } from '../../test/fixtures/innings'
import { demoLiveState } from '../../test/fixtures/session'
import type { LiveMatch } from '../live-match/state/liveMatch.types'
import { liveMatchReducer } from '../live-match/state/liveMatchReducer'
import { overLabel, predictionWindow, sameOver } from './predictionTarget'

function live(state = demoLiveState()): LiveMatch {
  if (state.phase !== 'live') throw new Error('not live')
  return state.live
}

const withBall = (seq: number) => live(liveMatchReducer(demoLiveState(), { type: 'ball', event: openingBalls()[seq - 1] }))

const withScore = (patch: Partial<NonNullable<LiveMatch['score']>>, extra: Partial<LiveMatch> = {}): LiveMatch => {
  const base = live()
  return { ...base, score: { ...base.score!, ...patch }, ...extra }
}

describe('predictionWindow', () => {
  it('offers the next over between overs (after over 1, before any ball of over 2)', () => {
    expect(predictionWindow(live())).toEqual({ target: { loopNo: 1, innings: 1, over: 1 }, inProgress: null })
  })

  it('once the over has started, it is in progress and the following over is offered', () => {
    expect(predictionWindow(withBall(9))).toEqual({ target: { loopNo: 1, innings: 1, over: 2 }, inProgress: { loopNo: 1, innings: 1, over: 1 } })
  })

  it('during the last over of innings 1, offers over 0 of innings 2', () => {
    const last = live()
    const lastBall = { ...last.recentBalls.at(-1)!, over: 19 }
    const state = { ...withScore({ legalBalls: 114 }), recentBalls: [...last.recentBalls, lastBall] }
    expect(predictionWindow(state).target).toEqual({ loopNo: 1, innings: 2, over: 0 })
  })

  it('after the first innings ends (all out or 20 overs), offers over 0 of innings 2', () => {
    expect(predictionWindow(withScore({ wickets: 10, legalBalls: 50 })).target).toEqual({ loopNo: 1, innings: 2, over: 0 })
    expect(predictionWindow(withScore({ legalBalls: 120 })).target).toEqual({ loopNo: 1, innings: 2, over: 0 })
  })

  it('after the second innings (target reached), offers over 0 of the next loop', () => {
    const chase = withScore({ innings: 2, runs: 60, legalBalls: 40 }, { target: 58 })
    expect(predictionWindow(chase).target).toEqual({ loopNo: 2, innings: 1, over: 0 })
  })

  it('nothing during the last over of the second innings', () => {
    const last = live()
    const lastBall = { ...last.recentBalls.at(-1)!, innings: 2 as const, over: 19 }
    const state = { ...withScore({ innings: 2, legalBalls: 115 }, { target: 300 }), recentBalls: [...last.recentBalls, lastBall] }
    expect(predictionWindow(state)).toEqual({ target: null, inProgress: { loopNo: 1, innings: 2, over: 19 } })
  })

  it('nothing without a live score', () => {
    expect(predictionWindow(null)).toEqual({ target: null, inProgress: null })
  })

  it('labels overs from 1 and compares by loop, innings and over', () => {
    expect(overLabel({ innings: 1, over: 0 })).toBe('Innings 1, over 1')
    expect(sameOver({ loopNo: 1, innings: 1, over: 2 }, { loopNo: 2, innings: 1, over: 2 })).toBe(false)
    expect(sameOver({ loopNo: null, innings: 1, over: 2 }, { loopNo: 2, innings: 1, over: 2 })).toBe(true)
  })
})
