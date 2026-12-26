import { describe, expect, it, vi } from 'vitest'
import { ApiError, createHttpClient, isRetryableStatus, parseRetryAfter, type ResponseParser } from './http'

const asIs: ResponseParser<unknown> = (data) => data

function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    ...init,
    headers: { 'Content-Type': 'application/json', ...init.headers },
  })
}

function clientWith(fetchImpl: typeof fetch, baseUrl = '') {
  return createHttpClient({ baseUrl, fetch: fetchImpl })
}

async function captureError(promise: Promise<unknown>): Promise<ApiError> {
  try {
    await promise
  } catch (error) {
    expect(error).toBeInstanceOf(ApiError)
    return error as ApiError
  }
  throw new Error('expected the request to fail')
}

describe('createHttpClient', () => {
  it('requests baseUrl + path with JSON headers and returns the parsed body', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({ value: 1 }))
    const client = clientWith(fetchMock, 'http://localhost:4000/')

    await expect(client.get('/api/thing', asIs)).resolves.toEqual({ value: 1 })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toBe('http://localhost:4000/api/thing')
    expect(init?.method).toBe('GET')
    expect(init?.headers).toEqual({ Accept: 'application/json' })
    expect(init?.body).toBeUndefined()
  })

  it('uses relative URLs with an empty base URL', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({}))
    await clientWith(fetchMock).get('/api/health', asIs)
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/health')
  })

  it('sends a JSON body with a Content-Type', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({ ok: true }))
    await clientWith(fetchMock).request('/api/x', asIs, { method: 'POST', body: { a: 1 } })
    const init = fetchMock.mock.calls[0]![1]!
    expect(init.method).toBe('POST')
    expect(init.body).toBe('{"a":1}')
    expect(init.headers).toEqual({ Accept: 'application/json', 'Content-Type': 'application/json' })
  })

  it('passes the AbortSignal to fetch', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({}))
    const controller = new AbortController()
    await clientWith(fetchMock).get('/api/x', asIs, { signal: controller.signal })
    expect(fetchMock.mock.calls[0]![1]?.signal).toBe(controller.signal)
  })

  it('rejects paths without a leading slash', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    await expect(clientWith(fetchMock).get('api/x', asIs)).rejects.toThrow(TypeError)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('normalizes a backend error body', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse(
        { error: { code: 'VALIDATION_ERROR', message: 'since must be an integer', details: { field: 'since' } } },
        { status: 400 },
      ),
    )
    const error = await captureError(clientWith(fetchMock).get('/api/x', asIs))
    expect(error).toMatchObject({
      kind: 'http',
      status: 400,
      code: 'VALIDATION_ERROR',
      message: 'since must be an integer',
      details: { field: 'since' },
      retryable: false,
      retryAfterMs: null,
    })
  })

  it('reports a non-JSON error body by status', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response('<html>Bad gateway</html>', { status: 502 }))
    const error = await captureError(clientWith(fetchMock).get('/api/x', asIs))
    expect(error).toMatchObject({ kind: 'http', status: 502, code: null, retryable: true })
    expect(error.message).toBe('Request failed with HTTP 502 (GET /api/x).')
  })

  it('marks 503 as retryable and reads Retry-After', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse({ error: { code: 'SERVICE_UNAVAILABLE', message: 'Busy' } }, { status: 503, headers: { 'Retry-After': '5' } }),
    )
    const error = await captureError(clientWith(fetchMock).get('/api/x', asIs))
    expect(error).toMatchObject({ kind: 'http', status: 503, code: 'SERVICE_UNAVAILABLE', retryable: true, retryAfterMs: 5000 })
  })

  it('reports a network failure', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('Failed to fetch'))
    const error = await captureError(clientWith(fetchMock).get('/api/x', asIs))
    expect(error).toMatchObject({ kind: 'network', status: null, retryable: true })
    expect(error.cause).toBeInstanceOf(TypeError)
  })

  it('reports a body that breaks off while being read as a network failure', async () => {
    const response = new Response('{}', { status: 200 })
    vi.spyOn(response, 'text').mockRejectedValue(new TypeError('terminated'))
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(response)
    const error = await captureError(clientWith(fetchMock).get('/api/x', asIs))
    expect(error).toMatchObject({ kind: 'network', status: 200, retryable: true })
  })

  it('treats invalid (e.g. truncated) JSON as a retryable invalid response, never as success', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response('{"balls":[{"seq":1},', { status: 200 }))
    const error = await captureError(clientWith(fetchMock).get('/api/x', asIs))
    expect(error).toMatchObject({ kind: 'invalid-response', status: 200, retryable: true })
  })

  it('treats an empty 200 body as an invalid response', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 200 }))
    const error = await captureError(clientWith(fetchMock).get('/api/x', asIs))
    expect(error.kind).toBe('invalid-response')
  })

  it('reports an unexpected response shape as a non-retryable invalid response', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({ nope: true }))
    const parse: ResponseParser<{ ok: true }> = () => {
      throw new Error('expected ok')
    }
    const error = await captureError(clientWith(fetchMock).get('/api/x', parse))
    expect(error).toMatchObject({ kind: 'invalid-response', status: 200, retryable: false })
    expect(error.message).toContain('expected ok')
  })

  it('reports cancellation as aborted, not as a network failure', async () => {
    const controller = new AbortController()
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(() => {
      controller.abort()
      return Promise.reject(new DOMException('The operation was aborted.', 'AbortError'))
    })
    const error = await captureError(clientWith(fetchMock).get('/api/x', asIs, { signal: controller.signal }))
    expect(error).toMatchObject({ kind: 'aborted', retryable: false })
  })

  it('does not call fetch when the signal is already aborted', async () => {
    const controller = new AbortController()
    controller.abort()
    const fetchMock = vi.fn<typeof fetch>()
    const error = await captureError(clientWith(fetchMock).get('/api/x', asIs, { signal: controller.signal }))
    expect(error.kind).toBe('aborted')
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('parseRetryAfter', () => {
  it('reads delay-seconds', () => {
    expect(parseRetryAfter('5')).toBe(5000)
    expect(parseRetryAfter(' 0 ')).toBe(0)
  })

  it('reads an HTTP date relative to now, never negative', () => {
    const now = Date.parse('2026-12-27T10:00:00Z')
    expect(parseRetryAfter('Sun, 27 Dec 2026 10:00:30 GMT', now)).toBe(30_000)
    expect(parseRetryAfter('Sun, 27 Dec 2026 09:00:00 GMT', now)).toBe(0)
  })

  it('returns null when absent or invalid', () => {
    expect(parseRetryAfter(null)).toBeNull()
    expect(parseRetryAfter('soon')).toBeNull()
    expect(parseRetryAfter('-5')).toBeNull()
  })
})

describe('isRetryableStatus', () => {
  it.each([408, 429, 500, 502, 503, 504])('%i is retryable', (status) => {
    expect(isRetryableStatus(status)).toBe(true)
  })

  it.each([400, 401, 403, 404, 409])('%i is not retryable', (status) => {
    expect(isRetryableStatus(status)).toBe(false)
  })
})
