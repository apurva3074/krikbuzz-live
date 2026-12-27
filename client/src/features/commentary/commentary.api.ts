import { httpClient } from '../../api/client'
import type { HttpClient } from '../../api/http'
import { field, readArray, readInt, readNullable, readRecord, readString } from '../../api/validate'

/** One ball's AI commentary line, by the ball's seq. */
export interface CommentaryLine {
  ballSeq: number
  text: string
}

/**
 * The commentary lines in a `GET /api/matches/:id/balls` response: each
 * ball's `commentary` (a string, or null when it has none yet). Only `seq`
 * and `commentary` are read here; the live session validates the balls.
 */
export function parseHistoryCommentary(data: unknown): CommentaryLine[] {
  const record = readRecord(data, 'response')
  const lines: CommentaryLine[] = []
  readArray(field(record, 'balls', 'response'), 'response.balls').forEach((item, i) => {
    const path = `response.balls[${i}]`
    const ball = readRecord(item, path)
    const text = readNullable(field(ball, 'commentary', path), `${path}.commentary`, (v, p) => readString(v, p, { nonEmpty: true }))
    if (text !== null) lines.push({ ballSeq: readInt(field(ball, 'seq', path), `${path}.seq`, 1), text })
  })
  return lines
}

export interface CommentaryApi {
  /** Lines of the balls after `since`. */
  since(matchId: string, since: number, options: { signal: AbortSignal }): Promise<CommentaryLine[]>
}

export function getHistoryCommentary(matchId: string, since: number, options: { signal?: AbortSignal } = {}, client: HttpClient = httpClient): Promise<CommentaryLine[]> {
  return client.get(`/api/matches/${encodeURIComponent(matchId)}/balls?since=${since}`, parseHistoryCommentary, options)
}

export const defaultCommentaryApi: CommentaryApi = {
  since: (matchId, since, options) => getHistoryCommentary(matchId, since, options),
}
