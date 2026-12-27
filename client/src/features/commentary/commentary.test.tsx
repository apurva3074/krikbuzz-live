import { act, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { DEMO_MATCH, demoLiveState, sessionState } from '../../test/fixtures/session'
import { openingBalls } from '../../test/fixtures/innings'
import type { CommentaryListener } from '../live-match/hooks/liveSessionStore'
import type { ConnectionStatus } from '../live-match/live/connection'
import { parseServerMessage } from '../live-match/live/protocol'
import { RecentDeliveries } from '../live-match/components/RecentDeliveries'
import { type CommentaryApi, parseHistoryCommentary } from './commentary.api'
import { CommentatedSessionPanel } from './CommentatedSessionPanel'

const flush = () => act(async () => {})

function channel() {
  const listeners = new Set<CommentaryListener>()
  return {
    subscribe: (listener: CommentaryListener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    emit: (ballSeq: number, text: string, matchId = 'demo') => act(() => listeners.forEach((l) => l({ type: 'commentary', matchId, ballSeq, text }))),
  }
}

const lines = () => within(screen.getByRole('list', { name: 'Ball-by-ball commentary' })).getAllByRole('listitem').map((li) => li.textContent)

describe('commentary protocol and history parsing', () => {
  it('parses the commentary WebSocket event', () => {
    expect(parseServerMessage('{"type":"commentary","matchId":"demo","ballSeq":4,"text":"Driven!"}')).toEqual({
      ok: true,
      message: { type: 'commentary', matchId: 'demo', ballSeq: 4, text: 'Driven!' },
    })
    expect(parseServerMessage('{"type":"commentary","matchId":"demo","ballSeq":0,"text":"x"}')).toMatchObject({ ok: false, error: { kind: 'invalid-message' } })
  })

  it('reads each ball\'s commentary from the history response, skipping nulls', () => {
    expect(parseHistoryCommentary({ balls: [{ seq: 1, commentary: null }, { seq: 2, commentary: 'Four!' }] })).toEqual([{ ballSeq: 2, text: 'Four!' }])
    expect(() => parseHistoryCommentary({ balls: [{ seq: 1, commentary: 7 }] })).toThrow()
  })
})

describe('RecentDeliveries commentary', () => {
  it('shows lines for balls on screen, newest first, next to their ball number', () => {
    const balls = openingBalls().slice(0, 8)
    render(<RecentDeliveries balls={balls} commentary={new Map([[balls[1]!.seq, 'Pushed for one.'], [balls[3]!.seq, 'Cracking drive!'], [999, 'Not shown']])} />)
    expect(lines()).toEqual([expect.stringContaining('Cracking drive!'), expect.stringContaining('Pushed for one.')])
  })

  it('shows no commentary section without lines', () => {
    render(<RecentDeliveries balls={openingBalls().slice(0, 3)} />)
    expect(screen.queryByRole('list', { name: 'Ball-by-ball commentary' })).toBeNull()
  })
})

describe('CommentatedSessionPanel', () => {
  const snapshot = (connection: ConnectionStatus) => ({ matchId: 'demo', state: sessionState({ live: demoLiveState(), connection }) })

  it('backfills from the ball history when live, then adds live commentary events', async () => {
    const state = demoLiveState()
    if (state.phase !== 'live') throw new Error('fixture is not live')
    const balls = state.live.recentBalls
    const latest = balls.at(-1)!.seq
    const api: CommentaryApi = { since: vi.fn(async () => [{ ballSeq: balls[0]!.seq, text: 'Off the mark.' }]) }
    const live = channel()
    render(<CommentatedSessionPanel match={DEMO_MATCH} snapshot={snapshot({ kind: 'live' })} onRetry={() => {}} subscribeCommentary={live.subscribe} commentaryApi={api} />)
    await flush()
    expect(api.since).toHaveBeenCalledWith('demo', Math.max(0, latest - 30), expect.anything())
    expect(lines()).toEqual([expect.stringContaining('Off the mark.')])

    live.emit(latest, 'Edged and gone!')
    live.emit(latest, 'Another match', 'other')
    expect(lines()).toEqual([expect.stringContaining('Edged and gone!'), expect.stringContaining('Off the mark.')])
  })

  it('a failed backfill only leaves commentary out; the scoreboard still renders', async () => {
    const api: CommentaryApi = { since: vi.fn(async () => Promise.reject(new Error('down'))) }
    render(<CommentatedSessionPanel match={DEMO_MATCH} snapshot={snapshot({ kind: 'live' })} onRetry={() => {}} subscribeCommentary={channel().subscribe} commentaryApi={api} />)
    await flush()
    expect(screen.getByText('Recent deliveries')).toBeInTheDocument()
    expect(screen.queryByRole('list', { name: 'Ball-by-ball commentary' })).toBeNull()
  })

  it('does not backfill until the connection is live', async () => {
    const api: CommentaryApi = { since: vi.fn(async () => []) }
    render(<CommentatedSessionPanel match={DEMO_MATCH} snapshot={snapshot({ kind: 'connecting', since: null })} onRetry={() => {}} subscribeCommentary={channel().subscribe} commentaryApi={api} />)
    await flush()
    expect(api.since).not.toHaveBeenCalled()
  })
})
