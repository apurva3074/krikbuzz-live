import { describe, expect, it, vi } from 'vitest'
import { getHealth, parseHealthResponse } from './health.api'
import { ApiError, createHttpClient } from './http'

function clientReturning(response: Response | Error) {
  const fetchMock = vi.fn<typeof fetch>()
  if (response instanceof Error) fetchMock.mockRejectedValue(response)
  else fetchMock.mockResolvedValue(response)
  return { fetchMock, client: createHttpClient({ baseUrl: '', fetch: fetchMock }) }
}

describe('getHealth', () => {
  it('returns the health status from GET /api/health', async () => {
    const { client, fetchMock } = clientReturning(new Response('{"status":"ok"}', { status: 200 }))
    await expect(getHealth({}, client)).resolves.toEqual({ status: 'ok' })
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/health')
    expect(fetchMock.mock.calls[0]![1]?.method).toBe('GET')
  })

  it('rejects an unexpected body', async () => {
    const { client } = clientReturning(new Response('{"status":"degraded"}', { status: 200 }))
    await expect(getHealth({}, client)).rejects.toMatchObject({ kind: 'invalid-response' })
  })

  it('rejects an HTTP error', async () => {
    const { client } = clientReturning(new Response('', { status: 503 }))
    await expect(getHealth({}, client)).rejects.toMatchObject({ kind: 'http', status: 503, retryable: true })
  })

  it('rejects a network failure', async () => {
    const { client } = clientReturning(new TypeError('Failed to fetch'))
    await expect(getHealth({}, client)).rejects.toBeInstanceOf(ApiError)
  })
})

describe('parseHealthResponse', () => {
  it('accepts the backend body', () => {
    expect(parseHealthResponse({ status: 'ok' })).toEqual({ status: 'ok' })
  })

  it.each([null, [], 'ok', {}, { status: 'OK' }])('rejects %j', (data) => {
    expect(() => parseHealthResponse(data)).toThrow()
  })
})
