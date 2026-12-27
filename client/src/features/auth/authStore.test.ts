import { describe, expect, it } from 'vitest'
import { TOKEN_STORAGE_KEY } from './tokenStorage'
import { ASHA, authResponse, authSetup, httpError, networkError, OTHER_TOKEN, TOKEN } from '../../test/fixtures/auth'

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('AuthStore: startup', () => {
  it('is anonymous without a stored token, without calling the server', () => {
    const { store, api } = authSetup()
    expect(store.getSnapshot()).toEqual({ status: 'unknown', restoreError: null })
    store.start()
    expect(store.getSnapshot()).toEqual({ status: 'anonymous' })
    expect(api.getMe).not.toHaveBeenCalled()
  })

  it('checks a stored token with /me and becomes authenticated', async () => {
    const { store, api } = authSetup({ token: TOKEN })
    store.start()
    expect(store.getSnapshot()).toEqual({ status: 'unknown', restoreError: null })
    expect(api.getMe).toHaveBeenCalledWith(TOKEN, expect.objectContaining({ signal: expect.any(AbortSignal) }))
    await flush()
    expect(store.getSnapshot()).toEqual({ status: 'authenticated', user: ASHA, token: TOKEN })
  })

  it('removes an invalid or expired token (401) and becomes anonymous', async () => {
    const { store, storage } = authSetup({ token: TOKEN, api: { getMe: async () => Promise.reject(httpError(401, 'UNAUTHENTICATED')) } })
    store.start()
    await flush()
    expect(store.getSnapshot()).toEqual({ status: 'anonymous' })
    expect(storage.data.has(TOKEN_STORAGE_KEY)).toBe(false)
  })

  it.each([
    ['a network failure', networkError()],
    ['a server error', httpError(503, 'SERVICE_UNAVAILABLE')],
  ])('keeps the token after %s and offers a retry', async (_label, error) => {
    let fail = true
    const { store, storage } = authSetup({
      token: TOKEN,
      api: { getMe: async () => (fail ? Promise.reject(error) : ASHA) },
    })
    store.start()
    await flush()
    expect(store.getSnapshot()).toEqual({ status: 'unknown', restoreError: error })
    expect(storage.data.get(TOKEN_STORAGE_KEY)).toBe(TOKEN)

    fail = false
    store.retry()
    expect(store.getSnapshot()).toEqual({ status: 'unknown', restoreError: null })
    await flush()
    expect(store.getSnapshot()).toMatchObject({ status: 'authenticated', user: ASHA })
  })

  it('start() is idempotent (StrictMode)', async () => {
    const { store, api } = authSetup({ token: TOKEN })
    store.start()
    store.start()
    await flush()
    expect(api.getMe).toHaveBeenCalledTimes(1)
  })
})

describe('AuthStore: login, signup, logout', () => {
  it('login stores the returned token and user; the email is normalised', async () => {
    const { store, storage, api } = authSetup()
    store.start()
    await expect(store.login({ email: '  Asha@Example.COM ', password: 'secret-password' })).resolves.toEqual(ASHA)
    expect(api.login).toHaveBeenCalledWith({ email: 'asha@example.com', password: 'secret-password' })
    expect(store.getSnapshot()).toEqual({ status: 'authenticated', user: ASHA, token: TOKEN })
    expect(storage.data.get(TOKEN_STORAGE_KEY)).toBe(TOKEN)
  })

  it('a failed login stores nothing and stays anonymous', async () => {
    const error = httpError(401, 'INVALID_CREDENTIALS')
    const { store, storage } = authSetup({ api: { login: async () => Promise.reject(error) } })
    store.start()
    await expect(store.login({ email: 'asha@example.com', password: 'wrong-password' })).rejects.toBe(error)
    expect(store.getSnapshot()).toEqual({ status: 'anonymous' })
    expect(storage.data.size).toBe(0)
  })

  it('signup stores the token and user; a failed signup stores nothing', async () => {
    const ok = authSetup()
    ok.store.start()
    await ok.store.signup({ name: '  Asha ', email: 'ASHA@example.com', password: 'secret-password' })
    expect(ok.api.signup).toHaveBeenCalledWith({ name: 'Asha', email: 'asha@example.com', password: 'secret-password' })
    expect(ok.store.getSnapshot()).toMatchObject({ status: 'authenticated', token: TOKEN })

    const failing = authSetup({ api: { signup: async () => Promise.reject(httpError(409, 'EMAIL_IN_USE')) } })
    failing.store.start()
    await expect(failing.store.signup({ name: 'Asha', email: 'asha@example.com', password: 'secret-password' })).rejects.toMatchObject({ code: 'EMAIL_IN_USE' })
    expect(failing.store.getSnapshot()).toEqual({ status: 'anonymous' })
    expect(failing.storage.data.size).toBe(0)
  })

  it('logout removes the token and the user', async () => {
    const { store, storage } = authSetup({ token: TOKEN })
    store.start()
    await flush()
    store.logout()
    expect(store.getSnapshot()).toEqual({ status: 'anonymous' })
    expect(storage.data.has(TOKEN_STORAGE_KEY)).toBe(false)
  })

  it('becomes anonymous when the token is removed elsewhere (a 401 on another request, another tab)', async () => {
    const { store, tokens } = authSetup({ token: TOKEN })
    store.start()
    await flush()
    tokens.clear()
    expect(store.getSnapshot()).toEqual({ status: 'anonymous' })
  })

  it('re-checks when another tab stores a different token', async () => {
    const { store, tokens } = authSetup({ api: { getMe: async () => ({ ...ASHA, name: 'Asha (tab 2)' }) } })
    store.start()
    tokens.set(OTHER_TOKEN)
    expect(store.getSnapshot()).toEqual({ status: 'unknown', restoreError: null })
    await flush()
    expect(store.getSnapshot()).toMatchObject({ status: 'authenticated', token: OTHER_TOKEN, user: { name: 'Asha (tab 2)' } })
  })

  it('a login during the startup check wins over the check', async () => {
    let resolveMe!: (user: typeof ASHA) => void
    const { store } = authSetup({ token: TOKEN, api: { getMe: () => new Promise((resolve) => (resolveMe = resolve)) } })
    store.start()
    await store.login({ email: 'asha@example.com', password: 'secret-password' })
    resolveMe({ ...ASHA, name: 'stale' })
    await flush()
    expect(store.getSnapshot()).toEqual({ status: 'authenticated', user: ASHA, token: authResponse().token })
  })
})
