import { describe, expect, it, vi } from 'vitest'
import { ballRange, matchPayload, unscoredMatchPayload } from '../test/fixtures/matches'
import { createHttpClient } from './http'
import { getBallHistory, getMatches } from './matches.api'

function respondWith(...responses: (Response | Error)[]) {
  const fetchMock = vi.fn<typeof fetch>()
  for (const response of responses) {
    if (response instanceof Error) fetchMock.mockRejectedValueOnce(response)
    else fetchMock.mockResolvedValueOnce(response)
  }
  return { fetchMock, client: createHttpClient({ baseUrl: '', fetch: fetchMock }) }
}

const json = (body: unknown, init: ResponseInit = {}) => new Response(JSON.stringify(body), init)

describe('getMatches', () => {
  it('requests GET /api/matches and returns validated matches', async () => {
    const { client, fetchMock } = respondWith(json({ matches: [matchPayload(), unscoredMatchPayload()] }))
    const matches = await getMatches({}, client)

    expect(fetchMock.mock.calls[0]![0]).toBe('/api/matches')
    expect(fetchMock.mock.calls[0]![1]?.method).toBe('GET')
    expect(matches.map((match) => [match.id, match.status, match.battingTeamId, match.lastSeq])).toEqual([
      ['demo', 'LIVE', 'team1', 39],
      ['upcoming', 'UPCOMING', null, null],
    ])
    expect(matches[0]!.teams[0]).toEqual({ id: 'team1', name: 'Coastal Comets', shortName: 'COM', batting: true })
  })

  it('returns [] for an empty list', async () => {
    const { client } = respondWith(json({ matches: [] }))
    await expect(getMatches({}, client)).resolves.toEqual([])
  })

  it('rejects a malformed response instead of returning []', async () => {
    const { client } = respondWith(json({ matches: [matchPayload({ runs: '42' })] }))
    await expect(getMatches({}, client)).rejects.toMatchObject({ kind: 'invalid-response', retryable: false })
  })

  it('rejects a body without matches', async () => {
    const { client } = respondWith(json({}))
    await expect(getMatches({}, client)).rejects.toMatchObject({ kind: 'invalid-response' })
  })

  it('rejects an HTTP error with the backend code and Retry-After', async () => {
    const { client } = respondWith(
      json({ error: { code: 'SERVICE_UNAVAILABLE', message: 'The server is busy; retry later' } }, { status: 503, headers: { 'Retry-After': '5' } }),
    )
    await expect(getMatches({}, client)).rejects.toMatchObject({
      kind: 'http',
      status: 503,
      code: 'SERVICE_UNAVAILABLE',
      retryable: true,
      retryAfterMs: 5000,
    })
  })

  it('rejects a network failure', async () => {
    const { client } = respondWith(new TypeError('Failed to fetch'))
    await expect(getMatches({}, client)).rejects.toMatchObject({ kind: 'network', retryable: true })
  })

  it('passes the AbortSignal and reports cancellation as aborted', async () => {
    const controller = new AbortController()
    const fetchMock = vi.fn<typeof fetch>((_input, init) => {
      expect(init?.signal).toBe(controller.signal)
      controller.abort()
      return Promise.reject(new DOMException('The operation was aborted.', 'AbortError'))
    })
    const client = createHttpClient({ baseUrl: '', fetch: fetchMock })
    await expect(getMatches({ signal: controller.signal }, client)).rejects.toMatchObject({ kind: 'aborted' })
  })
})

describe('getBallHistory', () => {
  it('requests the balls after since and returns them in seq order', async () => {
    const { client, fetchMock } = respondWith(json({ balls: ballRange(3, 36) }))
    const balls = await getBallHistory('demo', { since: 3 }, client)

    expect(fetchMock.mock.calls[0]![0]).toBe('/api/matches/demo/balls?since=3')
    expect(balls).toHaveLength(36)
    expect(balls.map((ball) => ball.seq)).toEqual(Array.from({ length: 36 }, (_, i) => 4 + i))
  })

  it('returns every ball the backend sends: the history is not limited client-side', async () => {
    const { client } = respondWith(json({ balls: ballRange(0, 250) }))
    await expect(getBallHistory('demo', {}, client)).resolves.toHaveLength(250)
  })

  it('defaults since to 0 and encodes the match id', async () => {
    const { client, fetchMock } = respondWith(json({ balls: [] }))
    await getBallHistory('a b/c', {}, client).catch(() => {})
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/matches/a%20b%2Fc/balls?since=0')
  })

  it('returns [] for an empty history', async () => {
    const { client } = respondWith(json({ balls: [] }))
    await expect(getBallHistory('demo', { since: 39 }, client)).resolves.toEqual([])
  })

  it('returns player names, keeping null names null', async () => {
    const [first, second] = ballRange(0, 2)
    const { client } = respondWith(json({ balls: [first, { ...second!, strikerName: null, bowlerName: null }] }))
    const balls = await getBallHistory('demo', {}, client)
    expect(balls[0]).toMatchObject({ strikerName: 'Striker One', nonStrikerName: 'Partner Two', bowlerName: 'Bowler Eleven', playerOutName: null })
    expect(balls[1]).toMatchObject({ strikerName: null, nonStrikerName: 'Partner Two', bowlerName: null, strikerId: 'team1-p01' })
  })

  it('rejects an invalid ball', async () => {
    const [ball] = ballRange(0, 1)
    const { client } = respondWith(json({ balls: [{ ...ball!, isLegal: 'yes' }] }))
    await expect(getBallHistory('demo', {}, client)).rejects.toMatchObject({ kind: 'invalid-response', retryable: false })
  })

  it('rejects a sequence gap or duplicate', async () => {
    const [a, , c] = ballRange(0, 3)
    const gap = respondWith(json({ balls: [a, c] }))
    await expect(getBallHistory('demo', {}, gap.client)).rejects.toMatchObject({ kind: 'invalid-response' })
    const duplicate = respondWith(json({ balls: [a, a] }))
    await expect(getBallHistory('demo', {}, duplicate.client)).rejects.toMatchObject({ kind: 'invalid-response' })
  })

  it('rejects a response cut off mid-stream as retryable, never as []', async () => {
    const complete = JSON.stringify({ balls: ballRange(0, 3) })
    const { client } = respondWith(new Response(complete.slice(0, complete.length - 40), { status: 200 }))
    await expect(getBallHistory('demo', {}, client)).rejects.toMatchObject({ kind: 'invalid-response', retryable: true })
  })

  it('rejects an unknown match as a non-retryable 404', async () => {
    const { client } = respondWith(json({ error: { code: 'NOT_FOUND', message: 'Match not found' } }, { status: 404 }))
    await expect(getBallHistory('nope', {}, client)).rejects.toMatchObject({ kind: 'http', status: 404, code: 'NOT_FOUND', retryable: false })
  })

  it('rejects a busy server as retryable with Retry-After', async () => {
    const { client } = respondWith(
      json({ error: { code: 'SERVICE_UNAVAILABLE', message: 'Too many history reads in progress; retry later' } }, { status: 503, headers: { 'Retry-After': '5' } }),
    )
    await expect(getBallHistory('demo', {}, client)).rejects.toMatchObject({ status: 503, retryable: true, retryAfterMs: 5000 })
  })

  it('rejects a network failure', async () => {
    const { client } = respondWith(new TypeError('Failed to fetch'))
    await expect(getBallHistory('demo', {}, client)).rejects.toMatchObject({ kind: 'network' })
  })

  it('reports cancellation as aborted', async () => {
    const controller = new AbortController()
    controller.abort()
    const { client, fetchMock } = respondWith()
    await expect(getBallHistory('demo', { signal: controller.signal }, client)).rejects.toMatchObject({ kind: 'aborted' })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each([
    ['an empty match id', '', {}],
    ['a match id over 64 characters', 'x'.repeat(65), {}],
    ['a negative since', 'demo', { since: -1 }],
    ['a fractional since', 'demo', { since: 1.5 }],
    ['a since above INT4_MAX', 'demo', { since: 2_147_483_648 }],
  ])('rejects %s before any request', async (_label, matchId, options) => {
    const { client, fetchMock } = respondWith()
    await expect(getBallHistory(matchId, options, client)).rejects.toBeInstanceOf(RangeError)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
