import { httpClient } from '../../api/client'
import type { HttpClient } from '../../api/http'
import { field, readArray, readInt, readNullable, readOneOf, readRecord, readString } from '../../api/validate'
import { parseLeaderboardEntries } from '../live-match/live/protocol'
import { BUCKETS, type Leaderboard, type MyPredictions, type Prediction, PREDICTION_STATUSES, type PredictionRequest } from './predictions.types'

export function parsePrediction(value: unknown, path = 'prediction'): Prediction {
  const record = readRecord(value, path)
  const get = (key: string) => field(record, key, path)
  const p = (key: string) => `${path}.${key}`
  return {
    id: readString(get('id'), p('id'), { nonEmpty: true }),
    matchId: readString(get('matchId'), p('matchId'), { nonEmpty: true }),
    loopNo: readInt(get('loopNo'), p('loopNo'), 1),
    innings: readOneOf(get('innings'), p('innings'), [1, 2] as const),
    over: readInt(get('over'), p('over'), 0),
    bucket: readOneOf(get('bucket'), p('bucket'), BUCKETS),
    status: readOneOf(get('status'), p('status'), PREDICTION_STATUSES),
    points: readInt(get('points'), p('points'), 0),
    actualRuns: readNullable(get('actualRuns'), p('actualRuns'), (v, q) => readInt(v, q, 0)),
    createdAt: readString(get('createdAt'), p('createdAt'), { nonEmpty: true }),
    settledAt: readNullable(get('settledAt'), p('settledAt'), (v, q) => readString(v, q, { nonEmpty: true })),
  }
}

export function parseLeaderboard(value: unknown, path = 'leaderboard'): Leaderboard {
  const record = readRecord(value, path)
  return {
    matchId: readString(field(record, 'matchId', path), `${path}.matchId`, { nonEmpty: true }),
    asOfSeq: readInt(field(record, 'asOfSeq', path), `${path}.asOfSeq`, 0),
    entries: parseLeaderboardEntries(field(record, 'entries', path), `${path}.entries`),
  }
}

const matchPath = (matchId: string) => `/api/matches/${encodeURIComponent(matchId)}`

/** `POST /api/matches/:id/predictions` (authenticated; the server adds the loop). */
export function submitPrediction(matchId: string, request: PredictionRequest, client: HttpClient = httpClient): Promise<Prediction> {
  return client.request(`${matchPath(matchId)}/predictions`, (data) => parsePrediction(readRecord(data, 'response').prediction, 'response.prediction'), {
    method: 'POST',
    body: request,
  })
}

/** `GET /api/matches/:id/predictions/me` (authenticated). */
export function getMyPredictions(matchId: string, options: { signal?: AbortSignal } = {}, client: HttpClient = httpClient): Promise<MyPredictions> {
  return client.get(
    `${matchPath(matchId)}/predictions/me`,
    (data) => {
      const record = readRecord(data, 'response')
      return {
        matchId: readString(field(record, 'matchId', 'response'), 'response.matchId', { nonEmpty: true }),
        currentLoopNo: readNullable(field(record, 'currentLoopNo', 'response'), 'response.currentLoopNo', (v, p) => readInt(v, p, 1)),
        predictions: readArray(field(record, 'predictions', 'response'), 'response.predictions').map((item, i) =>
          parsePrediction(item, `response.predictions[${i}]`),
        ),
      }
    },
    options,
  )
}

/** `GET /api/matches/:id/leaderboard` (public). */
export function getLeaderboard(matchId: string, options: { signal?: AbortSignal } = {}, client: HttpClient = httpClient): Promise<Leaderboard> {
  return client.get(`${matchPath(matchId)}/leaderboard`, (data) => parseLeaderboard(readRecord(data, 'response').leaderboard, 'response.leaderboard'), options)
}

/** The three calls, injectable as one object (tests pass fakes). */
export interface PredictionsApi {
  submit(matchId: string, request: PredictionRequest): Promise<Prediction>
  mine(matchId: string, options: { signal: AbortSignal }): Promise<MyPredictions>
  leaderboard(matchId: string, options: { signal: AbortSignal }): Promise<Leaderboard>
}

export const defaultPredictionsApi: PredictionsApi = {
  submit: (matchId, request) => submitPrediction(matchId, request),
  mine: (matchId, options) => getMyPredictions(matchId, options),
  leaderboard: (matchId, options) => getLeaderboard(matchId, options),
}
