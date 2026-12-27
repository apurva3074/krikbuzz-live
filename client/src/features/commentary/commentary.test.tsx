import { act, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { demoLiveState, sessionState } from '../../test/fixtures/session'
import { openingBalls } from '../../test/fixtures/innings'
import type { CommentaryListener } from '../live-match/hooks/liveSessionStore'
import type { ConnectionStatus } from '../live-match/live/connection'
import { parseServerMessage } from '../live-match/live/protocol'
import { DeliveryFeed } from '../live-match/components/DeliveryFeed'
import type { LiveSessionSnapshot } from '../live-match/hooks/liveSessionStore'
import { type CommentaryApi, parseHistoryCommentary } from './commentary.api'
import { useCommentary } from './useCommentary'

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

/** The Match Centre's wiring: one useCommentary per match, its lines shown ball by ball. */
function Commentated({ snapshot, subscribeCommentary, api }: { snapshot: LiveSessionSnapshot; subscribeCommentary: (l: CommentaryListener) => () => void; api: CommentaryApi }) {
  const live = snapshot.state.live.phase === 'live' ? snapshot.state.live.live : null
  const commentary = useCommentary({ matchId: 'demo', connection: snapshot.state.connection, latestSeq: live?.recentBalls.at(-1)?.seq ?? null, subscribeCommentary, api })
  return <DeliveryFeed balls={live?.recentBalls ?? []} commentary={commentary} />
}

/** The commentary lines shown in the Ball by ball feed, newest first (balls without one show none). */
const lines = () =>
  within(screen.getByRole('list', { name: 'Ball by ball' }))
    .getAllByRole('listitem')
    .map((li) => li.querySelector('p')?.textContent ?? null)
    .filter((t): t is string => t !== null)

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

describe('Ball by ball commentary', () => {
  it('shows each line beside its own ball, newest first', () => {
    const balls = openingBalls().slice(0, 8)
    render(<DeliveryFeed balls={balls} commentary={new Map([[balls[1]!.seq, 'Pushed for one.'], [balls[3]!.seq, 'Cracking drive!'], [999, 'Not shown']])} />)
    expect(lines()).toEqual(['Cracking drive!', 'Pushed for one.'])
  })

  it('shows no lines without commentary', () => {
    render(<DeliveryFeed balls={openingBalls().slice(0, 3)} />)
    expect(lines()).toEqual([])
  })
})

describe('useCommentary in the Match Centre', () => {
  const snapshot = (connection: ConnectionStatus): LiveSessionSnapshot => ({ matchId: 'demo', state: sessionState({ live: demoLiveState(), connection }) })

  it('backfills from the ball history when live, then adds live commentary events', async () => {
    const state = demoLiveState()
    if (state.phase !== 'live') throw new Error('fixture is not live')
    const balls = state.live.recentBalls
    const latest = balls.at(-1)!.seq
    const api: CommentaryApi = { since: vi.fn(async () => [{ ballSeq: balls.at(-2)!.seq, text: 'Off the mark.' }]) }
    const live = channel()
    render(<Commentated snapshot={snapshot({ kind: 'live' })} subscribeCommentary={live.subscribe} api={api} />)
    await flush()
    expect(api.since).toHaveBeenCalledWith('demo', Math.max(0, latest - 30), expect.anything())
    expect(lines()).toEqual(['Off the mark.'])

    live.emit(latest, 'Edged and gone!')
    live.emit(latest, 'Another match', 'other')
    expect(lines()).toEqual(['Edged and gone!', 'Off the mark.'])
  })

  it('a failed backfill only leaves commentary out; the deliveries still show', async () => {
    const api: CommentaryApi = { since: vi.fn(async () => Promise.reject(new Error('down'))) }
    render(<Commentated snapshot={snapshot({ kind: 'live' })} subscribeCommentary={channel().subscribe} api={api} />)
    await flush()
    expect(screen.getByRole('heading', { name: 'Ball by ball' })).toBeInTheDocument()
    expect(screen.getByRole('list', { name: 'Ball by ball' })).toBeInTheDocument()
  })

  it('does not backfill until the connection is live', async () => {
    const api: CommentaryApi = { since: vi.fn(async () => []) }
    render(<Commentated snapshot={snapshot({ kind: 'connecting', since: null })} subscribeCommentary={channel().subscribe} api={api} />)
    await flush()
    expect(api.since).not.toHaveBeenCalled()
  })
})
