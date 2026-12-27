import { afterEach, describe, expect, it, vi } from 'vitest'
import { httpClient } from './client'
import { tokenStore } from '../features/auth/tokenStorage'

afterEach(() => tokenStore.clear())

const respond = (status: number, code: string) =>
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: { code, message: code } }), { status })))

describe('the application HTTP client', () => {
  it('removes the stored token on 401 UNAUTHENTICATED (expired or invalid)', async () => {
    tokenStore.set('a.b.c')
    respond(401, 'UNAUTHENTICATED')
    await expect(httpClient.get('/api/matches/demo/predictions/me', (d) => d)).rejects.toMatchObject({ status: 401 })
    expect(tokenStore.get()).toBeNull()
  })

  it('keeps the token on 401 INVALID_CREDENTIALS (a wrong password)', async () => {
    tokenStore.set('a.b.c')
    respond(401, 'INVALID_CREDENTIALS')
    await expect(httpClient.request('/api/auth/login', (d) => d, { method: 'POST', body: {} })).rejects.toMatchObject({ status: 401 })
    expect(tokenStore.get()).toBe('a.b.c')
  })

  it('sends the stored token as a Bearer token', async () => {
    tokenStore.set('a.b.c')
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    await httpClient.get('/api/health', (d) => d)
    expect(fetchMock.mock.calls[0]).toEqual(['/api/health', expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer a.b.c' }) })])
  })
})
