/**
 * Runtime validation of the match API responses. Each parser accepts the
 * backend's documented shape only and returns a fresh object holding just the
 * known fields; anything malformed throws a ResponseValidationError (which
 * the HTTP client reports as an `invalid-response` ApiError). Nothing is
 * coerced or replaced by defaults.
 *
 * Unknown extra properties are ignored, not copied, so an additive backend
 * change does not break the client.
 */
import { EXTRA_TYPES, WICKET_TYPES, type BallEvent, type ExtraType } from './types/ball'
import { MATCH_FORMATS, MATCH_STATUSES, RESULT_TYPES, type InningsTotal, type Match, type MatchResult, type MatchScore, type NoMatchScore, type Team } from './types/match'
import {
  field,
  invalid,
  readArray,
  readBoolean,
  readFiniteNumber,
  readInt,
  readNullable,
  readOneOf,
  readRecord,
  readString,
} from './validate'

const BALLS_PER_OVER = 6

const readId = (value: unknown, path: string) => readString(value, path, { nonEmpty: true })
const readName = (value: unknown, path: string) => readString(value, path, { nonEmpty: true })
const readCount = (value: unknown, path: string) => readInt(value, path, 0)
const readPenalty = (value: unknown, path: string) => readOneOf(value, path, [0, 1] as const)

// ---------------------------------------------------------------------------
// GET /api/matches
// ---------------------------------------------------------------------------

export function parseTeam(value: unknown, path: string): Team {
  const record = readRecord(value, path)
  return {
    id: readId(field(record, 'id', path), `${path}.id`),
    name: readString(field(record, 'name', path), `${path}.name`),
    shortName: readString(field(record, 'shortName', path), `${path}.shortName`),
    batting: readBoolean(field(record, 'batting', path), `${path}.batting`),
  }
}

const SCORE_FIELDS = ['innings', 'runs', 'wickets', 'legalBalls', 'runRate', 'lastSeq'] as const satisfies readonly (keyof MatchScore)[]

function parseScore(record: Record<string, unknown>, path: string): MatchScore | NoMatchScore {
  const raw = Object.fromEntries(SCORE_FIELDS.map((key) => [key, field(record, key, path)])) as Record<
    (typeof SCORE_FIELDS)[number],
    unknown
  >
  const nullFields = SCORE_FIELDS.filter((key) => raw[key] === null)
  if (nullFields.length === SCORE_FIELDS.length) {
    return { innings: null, runs: null, wickets: null, legalBalls: null, runRate: null, lastSeq: null }
  }
  if (nullFields.length > 0) {
    invalid(path, `must have all score fields set or all null; null: ${nullFields.join(', ')}`)
  }
  return {
    innings: readInt(raw.innings, `${path}.innings`, 1),
    runs: readCount(raw.runs, `${path}.runs`),
    wickets: readCount(raw.wickets, `${path}.wickets`),
    legalBalls: readCount(raw.legalBalls, `${path}.legalBalls`),
    runRate: readFiniteNumber(raw.runRate, `${path}.runRate`, 0),
    lastSeq: readCount(raw.lastSeq, `${path}.lastSeq`),
  }
}

/** `latestResult`: winner and margin are null exactly for a TIE, and the winner is one of the match's sides. */
export function parseMatchResult(value: unknown, path: string, teams: readonly Team[]): MatchResult {
  const record = readRecord(value, path)
  const loopNo = readInt(field(record, 'loopNo', path), `${path}.loopNo`, 1)
  const summary = readString(field(record, 'summary', path), `${path}.summary`, { nonEmpty: true })
  const resultType = readOneOf(field(record, 'resultType', path), `${path}.resultType`, RESULT_TYPES)
  const winnerTeamId = readNullable(field(record, 'winnerTeamId', path), `${path}.winnerTeamId`, readId)
  const margin = readNullable(field(record, 'margin', path), `${path}.margin`, (v, p) => readInt(v, p, 1))
  const totals = record.team1 === undefined && record.team2 === undefined ? null : { team1: parseTotal(record.team1, `${path}.team1`), team2: parseTotal(record.team2, `${path}.team2`) }
  if (resultType === 'TIE') {
    if (winnerTeamId !== null || margin !== null) invalid(path, 'a TIE must have a null winnerTeamId and margin')
    return { loopNo, summary, totals, resultType, winnerTeamId: null, margin: null }
  }
  if (winnerTeamId === null || margin === null) invalid(path, `${resultType} must have a winnerTeamId and a margin`)
  if (teams.length > 0 && !teams.some((team) => team.id === winnerTeamId)) {
    invalid(`${path}.winnerTeamId`, `must be one of the match's teams, got ${JSON.stringify(winnerTeamId)}`)
  }
  return { loopNo, summary, totals, resultType, winnerTeamId, margin }
}

function parseTotal(value: unknown, path: string): InningsTotal {
  const raw = readRecord(value, path)
  return { runs: readCount(raw.runs, `${path}.runs`), wickets: readCount(raw.wickets, `${path}.wickets`), legalBalls: readCount(raw.legalBalls, `${path}.legalBalls`) }
}

export function parseMatch(value: unknown, path: string): Match {
  const record = readRecord(value, path)
  const id = readId(field(record, 'id', path), `${path}.id`)
  const name = readString(field(record, 'name', path), `${path}.name`)
  const status = readOneOf(field(record, 'status', path), `${path}.status`, MATCH_STATUSES)
  const venue = readNullable(field(record, 'venue', path), `${path}.venue`, (v, p) => readString(v, p))
  const format = readOneOf(field(record, 'format', path), `${path}.format`, MATCH_FORMATS)
  const startsAt = readNullable(field(record, 'startsAt', path), `${path}.startsAt`, (v, p) => {
    const text = readString(v, p, { nonEmpty: true })
    if (Number.isNaN(Date.parse(text))) invalid(p, `must be an ISO 8601 date, got ${JSON.stringify(text)}`)
    return text
  })

  const rawTeams = readArray(field(record, 'teams', path), `${path}.teams`)
  if (rawTeams.length > 2) invalid(`${path}.teams`, `must have at most 2 entries, got ${rawTeams.length}`)
  const teams = rawTeams.map((team, i) => parseTeam(team, `${path}.teams[${i}]`))
  if (teams.length === 2 && teams[0]!.id === teams[1]!.id) invalid(`${path}.teams`, 'must not list the same team twice')

  const battingTeamId = readNullable(field(record, 'battingTeamId', path), `${path}.battingTeamId`, readId)
  const score = parseScore(record, path)

  // The backend derives both from the same rule: exactly the side batting in
  // the current innings (none without a score).
  const battingSides = teams.filter((team) => team.batting)
  if (battingSides.length > 1) invalid(`${path}.teams`, 'must have at most one batting side')
  if (score.lastSeq === null && battingSides.length > 0) invalid(`${path}.teams`, 'must have no batting side without a score')
  const expectedBattingTeamId = battingSides[0]?.id ?? null
  if (battingTeamId !== expectedBattingTeamId) {
    invalid(
      `${path}.battingTeamId`,
      `must be the id of the side marked batting (${JSON.stringify(expectedBattingTeamId)}), got ${JSON.stringify(battingTeamId)}`,
    )
  }

  const latestResult = readNullable(field(record, 'latestResult', path), `${path}.latestResult`, (v, p) => parseMatchResult(v, p, teams))

  return { id, name, status, venue, format, startsAt, latestResult, teams, battingTeamId, ...score }
}

/** `{ "matches": [...] }`. An empty list is valid; a missing or malformed one is not. */
export function parseMatchListResponse(data: unknown): Match[] {
  const record = readRecord(data, 'response')
  const matches = readArray(field(record, 'matches', 'response'), 'response.matches').map((match, i) =>
    parseMatch(match, `response.matches[${i}]`),
  )
  const seen = new Set<string>()
  matches.forEach((match, i) => {
    if (seen.has(match.id)) invalid(`response.matches[${i}].id`, `duplicates match ${JSON.stringify(match.id)}`)
    seen.add(match.id)
  })
  return matches
}

// ---------------------------------------------------------------------------
// Ball events (GET /api/matches/:id/balls, and later the WebSocket)
// ---------------------------------------------------------------------------

/** The primary extra, by the backend's rule (simulator.mappers.ts deriveExtraType). */
function deriveExtraType(ball: Pick<BallEvent, 'widePenalty' | 'noBallPenalty' | 'byeRuns' | 'legByeRuns'>): ExtraType | null {
  if (ball.widePenalty === 1) return 'WIDE'
  if (ball.noBallPenalty === 1) return 'NO_BALL'
  if (ball.byeRuns > 0) return 'BYE'
  if (ball.legByeRuns > 0) return 'LEG_BYE'
  return null
}

/**
 * One `ball` event. Besides each field's type and range, it checks the same
 * consistency rules the backend's ballEventSchema enforces.
 */
export function parseBallEvent(value: unknown, path: string): BallEvent {
  const record = readRecord(value, path)
  const get = (key: string) => field(record, key, path)
  const at = (key: string) => `${path}.${key}`
  const nullable = <T>(key: string, read: (value: unknown, path: string) => T) => readNullable(get(key), at(key), read)

  const ball: BallEvent = {
    type: readOneOf(get('type'), at('type'), ['ball'] as const),
    matchId: readId(get('matchId'), at('matchId')),
    seq: readInt(get('seq'), at('seq'), 1),
    loopNo: readInt(get('loopNo'), at('loopNo'), 1),
    innings: readOneOf(get('innings'), at('innings'), [1, 2] as const),
    over: readCount(get('over'), at('over')),
    ballInOver: readInt(get('ballInOver'), at('ballInOver'), 1, BALLS_PER_OVER),

    strikerId: readId(get('strikerId'), at('strikerId')),
    nonStrikerId: readId(get('nonStrikerId'), at('nonStrikerId')),
    bowlerId: readId(get('bowlerId'), at('bowlerId')),

    runsBat: readCount(get('runsBat'), at('runsBat')),
    widePenalty: readPenalty(get('widePenalty'), at('widePenalty')),
    wideCompletedRuns: readCount(get('wideCompletedRuns'), at('wideCompletedRuns')),
    noBallPenalty: readPenalty(get('noBallPenalty'), at('noBallPenalty')),
    byeRuns: readCount(get('byeRuns'), at('byeRuns')),
    legByeRuns: readCount(get('legByeRuns'), at('legByeRuns')),
    extraRuns: readCount(get('extraRuns'), at('extraRuns')),
    totalRuns: readCount(get('totalRuns'), at('totalRuns')),
    extraType: nullable('extraType', (v, p) => readOneOf(v, p, EXTRA_TYPES)),
    isLegal: readBoolean(get('isLegal'), at('isLegal')),

    isWicket: readBoolean(get('isWicket'), at('isWicket')),
    wicketType: nullable('wicketType', (v, p) => readOneOf(v, p, WICKET_TYPES)),
    playerOutId: nullable('playerOutId', readId),
    nextBatterId: nullable('nextBatterId', readId),

    strikerName: nullable('strikerName', readName),
    nonStrikerName: nullable('nonStrikerName', readName),
    bowlerName: nullable('bowlerName', readName),
    playerOutName: nullable('playerOutName', readName),

    runsAfter: readCount(get('runsAfter'), at('runsAfter')),
    wicketsAfter: readCount(get('wicketsAfter'), at('wicketsAfter')),
    legalBallsAfter: readCount(get('legalBallsAfter'), at('legalBallsAfter')),
  }

  const extrasSum = ball.widePenalty + ball.wideCompletedRuns + ball.noBallPenalty + ball.byeRuns + ball.legByeRuns
  if (ball.extraRuns !== extrasSum) invalid(at('extraRuns'), `must equal the sum of the extras (${extrasSum}), got ${ball.extraRuns}`)
  if (ball.totalRuns !== ball.runsBat + ball.extraRuns) {
    invalid(at('totalRuns'), `must equal runsBat + extraRuns (${ball.runsBat + ball.extraRuns}), got ${ball.totalRuns}`)
  }
  if (ball.isLegal !== (ball.widePenalty === 0 && ball.noBallPenalty === 0)) invalid(at('isLegal'), 'must match the wide/no-ball penalties')
  if (ball.isWicket !== (ball.wicketType !== null)) invalid(at('isWicket'), 'must match wicketType')
  if ((ball.playerOutId === null) !== (ball.wicketType === null)) invalid(at('playerOutId'), 'must be set exactly on a wicket')
  if (ball.nextBatterId !== null && ball.wicketType === null) invalid(at('nextBatterId'), 'requires a wicket')
  if (ball.playerOutId === null && ball.playerOutName !== null) invalid(at('playerOutName'), 'requires playerOutId')
  const extraType = deriveExtraType(ball)
  if (ball.extraType !== extraType) invalid(at('extraType'), `must be ${JSON.stringify(extraType)} for these extras, got ${JSON.stringify(ball.extraType)}`)
  const legalBallsBefore = ball.legalBallsAfter - (ball.isLegal ? 1 : 0)
  if (legalBallsBefore < 0) invalid(at('legalBallsAfter'), 'is too low for this delivery')
  const expectedBallInOver = (legalBallsBefore % BALLS_PER_OVER) + 1
  if (ball.ballInOver !== expectedBallInOver) {
    invalid(at('ballInOver'), `must be ${expectedBallInOver} for legalBallsAfter ${ball.legalBallsAfter}, got ${ball.ballInOver}`)
  }

  return ball
}

/**
 * `{ "balls": [...] }` for `?since=<since>`. The backend returns every ball
 * with seq > since, ascending and gap-free, so the balls must be exactly
 * since+1, since+2, …: a duplicate, gap or out-of-order seq is rejected, as
 * is a ball of another match. An empty list is valid.
 */
export function parseBallHistoryResponse(data: unknown, request: { matchId: string; since: number }): BallEvent[] {
  const record = readRecord(data, 'response')
  const balls = readArray(field(record, 'balls', 'response'), 'response.balls').map((ball, i) =>
    parseBallEvent(ball, `response.balls[${i}]`),
  )
  balls.forEach((ball, i) => {
    const path = `response.balls[${i}]`
    if (ball.matchId !== request.matchId) {
      invalid(`${path}.matchId`, `must be the requested match ${JSON.stringify(request.matchId)}, got ${JSON.stringify(ball.matchId)}`)
    }
    const expectedSeq = request.since + 1 + i
    if (ball.seq !== expectedSeq) {
      invalid(`${path}.seq`, `must be ${expectedSeq} (gap-free after since=${request.since}), got ${ball.seq}`)
    }
  })
  return balls
}
