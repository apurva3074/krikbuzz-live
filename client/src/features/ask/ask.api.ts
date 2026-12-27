import { httpClient } from '../../api/client'
import type { HttpClient } from '../../api/http'
import { field, readArray, readBoolean, readInt, readNullable, readOneOf, readRecord, readString } from '../../api/validate'

export const ASK_MIN_CHARS = 3
export const ASK_MAX_CHARS = 300

/** A fact an answer was built from (the server's stats service computed it). */
export interface AskFact {
  key: string
  label: string
  value: string | number
}

export type AskRefusalReason = 'NO_DATA' | 'UNANSWERABLE' | 'UNVERIFIED'

/** `POST /api/matches/:id/ask`: an answer from the match's facts, or a refusal. */
export type AskResult =
  | { answered: true; answer: string; facts: AskFact[]; asOfSeq: number | null }
  | { answered: false; reason: AskRefusalReason; answer: string; asOfSeq: number | null }

export function parseAskResult(data: unknown): AskResult {
  const record = readRecord(data, 'response')
  const get = (key: string) => field(record, key, 'response')
  const answer = readString(get('answer'), 'response.answer', { nonEmpty: true })
  const asOfSeq = readNullable(get('asOfSeq'), 'response.asOfSeq', (v, p) => readInt(v, p, 0))
  if (!readBoolean(get('answered'), 'response.answered')) {
    return { answered: false, reason: readOneOf(get('reason'), 'response.reason', ['NO_DATA', 'UNANSWERABLE', 'UNVERIFIED'] as const), answer, asOfSeq }
  }
  const facts = readArray(get('facts'), 'response.facts').map((item, i) => {
    const path = `response.facts[${i}]`
    const fact = readRecord(item, path)
    const value = field(fact, 'value', path)
    return {
      key: readString(field(fact, 'key', path), `${path}.key`, { nonEmpty: true }),
      label: readString(field(fact, 'label', path), `${path}.label`),
      value: typeof value === 'number' && Number.isFinite(value) ? value : readString(value, `${path}.value`),
    }
  })
  return { answered: true, answer, facts, asOfSeq }
}

/** Authenticated; the asker is the token's user. */
export function askMatch(matchId: string, question: string, client: HttpClient = httpClient): Promise<AskResult> {
  return client.request(`/api/matches/${encodeURIComponent(matchId)}/ask`, parseAskResult, { method: 'POST', body: { question } })
}

export interface AskApi {
  ask(matchId: string, question: string): Promise<AskResult>
}

export const defaultAskApi: AskApi = { ask: (matchId, question) => askMatch(matchId, question) }
