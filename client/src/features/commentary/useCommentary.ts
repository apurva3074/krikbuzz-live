/**
 * AI commentary lines for one match, by ball seq: live `commentary` events
 * from the existing session's socket (no second connection), plus a
 * backfill from the ball history whenever a connection goes live (lines are
 * never replayed over the socket, so those written while disconnected, or
 * before this page opened, come from GET /api/matches/:id/balls).
 *
 * Commentary is display-only: a failed backfill is ignored (the next live
 * connection tries again) and never affects the score. Mount it with a key
 * of the match id.
 */
import { useEffect, useEffectEvent, useState } from 'react'
import type { CommentaryListener } from '../live-match/hooks/liveSessionStore'
import type { ConnectionStatus } from '../live-match/live/connection'
import { type CommentaryApi, defaultCommentaryApi } from './commentary.api'

/** Balls looked back on each backfill (four overs and change, extras included). */
export const COMMENTARY_BACKFILL_BALLS = 30
/** Lines kept in memory; the oldest are forgotten first. */
export const MAX_COMMENTARY_LINES = 200

export interface UseCommentaryOptions {
  matchId: string
  connection: ConnectionStatus | null
  /** Seq of the latest ball the page shows (null before the first). */
  latestSeq: number | null
  subscribeCommentary: (listener: CommentaryListener) => () => void
  api?: CommentaryApi
}

function withLines(current: ReadonlyMap<number, string>, lines: readonly { ballSeq: number; text: string }[]): ReadonlyMap<number, string> {
  const fresh = lines.filter((line) => current.get(line.ballSeq) !== line.text)
  if (fresh.length === 0) return current
  const next = new Map(current)
  for (const line of fresh) next.set(line.ballSeq, line.text)
  if (next.size > MAX_COMMENTARY_LINES) {
    const keep = [...next.keys()].sort((a, b) => a - b).slice(-MAX_COMMENTARY_LINES)
    return new Map(keep.map((seq) => [seq, next.get(seq)!]))
  }
  return next
}

export function useCommentary({ matchId, connection, latestSeq, subscribeCommentary, api = defaultCommentaryApi }: UseCommentaryOptions): ReadonlyMap<number, string> {
  const [lines, setLines] = useState<ReadonlyMap<number, string>>(() => new Map())

  useEffect(
    () =>
      subscribeCommentary((event) => {
        if (event.matchId === matchId) setLines((current) => withLines(current, [{ ballSeq: event.ballSeq, text: event.text }]))
      }),
    [subscribeCommentary, matchId],
  )

  // A new object for every (re)connection that went live.
  const liveConnection = connection?.kind === 'live' ? connection : null
  const backfill = useEffectEvent((signal: AbortSignal) => api.since(matchId, Math.max(0, (latestSeq ?? 0) - COMMENTARY_BACKFILL_BALLS), { signal }))
  useEffect(() => {
    if (liveConnection === null) return
    const controller = new AbortController()
    backfill(controller.signal).then(
      (fetched) => {
        if (!controller.signal.aborted) setLines((current) => withLines(current, fetched))
      },
      () => {
        // Display-only: retried at the next live connection.
      },
    )
    return () => controller.abort()
  }, [liveConnection])

  return lines
}
