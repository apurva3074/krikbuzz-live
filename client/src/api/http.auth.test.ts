import { describe, expect, it, vi } from 'vitest'
import { createHttpClient } from './http'

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
const identity = (data: unknown) => data

function client(token: string | null, response: () => Response = () => json({ ok: true })) {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => response())
  const onUnauthorized = vi.fn()
  const http = createHttpClient({ baseUrl: '', fetch, getToken: () => token, onUnauthorized })
  const headersOf = (call = 0) => (fetch.mock.calls[call]![1]!.headers ?? {}) as Record<string, string>
  return { http, fetch, onUnauthorized, headersOf }
}

describe('HTTP client: access token provider', () => {
  it('attaches Authorization: Bearer <token> when a token exists', async () => {
    const t = client('a.b.c')
    await t.http.get('/api/anything', identity)
    expect(t.headersOf()).toMatchObject({ Authorization: 'Bearer a.b.c', Accept: 'application/json' })
  })

  it('sends no Authorization header without a token (public requests unchanged)', async () => {
    const t = client(null)
    await t.http.get('/api/matches', identity)
    expect(t.headersOf()).toEqual({ Accept: 'application/json' })
  })

  it('works exactly as before without a provider', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => json({ ok: true }))
    await createHttpClient({ baseUrl: '', fetch }).get('/api/health', identity)
    expect(fetch.mock.calls[0]![1]!.headers).toEqual({ Accept: 'application/json' })
  })

  it('never replaces a caller-supplied Authorization header', async () => {
    const t = client('a.b.c')
    await t.http.get('/api/auth/me', identity, { headers: { authorization: 'Bearer explicit' } })
    expect(t.headersOf()).toEqual({ Accept: 'application/json', authorization: 'Bearer explicit' })
  })

  it('reports a 401 for a request that carried the token, once, and still rejects (no retry)', async () => {
    const t = client('a.b.c', () => json({ error: { code: 'UNAUTHENTICATED', message: 'Invalid or expired access token' } }, 401))
    await expect(t.http.get('/api/matches/demo/predictions/me', identity)).rejects.toMatchObject({ status: 401, code: 'UNAUTHENTICATED' })
    expect(t.onUnauthorized).toHaveBeenCalledWith('a.b.c', 'UNAUTHENTICATED')
    expect(t.fetch).toHaveBeenCalledTimes(1)
  })

  it('does not report a 401 when the token was not sent (anonymous, or an explicit header)', async () => {
    const response = () => json({ error: { code: 'INVALID_CREDENTIALS', message: 'Invalid email or password' } }, 401)
    const anonymous = client(null, response)
    await expect(anonymous.http.request('/api/auth/login', identity, { method: 'POST', body: {} })).rejects.toMatchObject({ status: 401 })
    expect(anonymous.onUnauthorized).not.toHaveBeenCalled()
    const explicit = client('a.b.c', response)
    await expect(explicit.http.get('/api/auth/me', identity, { headers: { Authorization: 'Bearer other' } })).rejects.toMatchObject({ status: 401 })
    expect(explicit.onUnauthorized).not.toHaveBeenCalled()
  })

  it('passes the error code, so a wrong password (INVALID_CREDENTIALS) is not mistaken for a dead token', async () => {
    const t = client('a.b.c', () => json({ error: { code: 'INVALID_CREDENTIALS', message: 'Invalid email or password' } }, 401))
    await expect(t.http.request('/api/auth/login', identity, { method: 'POST', body: {} })).rejects.toMatchObject({ status: 401 })
    expect(t.onUnauthorized).toHaveBeenCalledWith('a.b.c', 'INVALID_CREDENTIALS')
  })

  it('keeps the existing error handling: 429 with Retry-After stays a retryable http error', async () => {
    const t = client('a.b.c', () => new Response('{"error":{"code":"TOO_MANY_REQUESTS","message":"Too many"}}', { status: 429, headers: { 'Retry-After': '30' } }))
    await expect(t.http.get('/api/x', identity)).rejects.toMatchObject({ kind: 'http', status: 429, code: 'TOO_MANY_REQUESTS', retryable: true, retryAfterMs: 30_000 })
    expect(t.onUnauthorized).not.toHaveBeenCalled()
  })
})
