/** Test doubles for the auth feature: a fake API and stores on a fresh in-memory storage. */
import { vi } from 'vitest'
import { ApiError } from '../../api/http'
import type { AuthResponse, AuthUser } from '../../features/auth/auth.types'
import { type AuthApi, AuthStore } from '../../features/auth/authStore'
import { createTokenStore, type TokenStore } from '../../features/auth/tokenStorage'

export const ASHA: AuthUser = { id: 'user-asha', name: 'Asha', email: 'asha@example.com', role: 'FAN', createdAt: '2026-12-27T08:00:00.000Z' }
export const TOKEN = 'header.payload.signature'
export const OTHER_TOKEN = 'header.other.signature'

export const authResponse = (user: AuthUser = ASHA, token = TOKEN): AuthResponse => ({ token, user })

export function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial))
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
    data,
  }
}

export function fakeAuthApi(overrides: Partial<AuthApi> = {}) {
  return {
    login: vi.fn<AuthApi['login']>(async () => authResponse()),
    signup: vi.fn<AuthApi['signup']>(async () => authResponse()),
    getMe: vi.fn<AuthApi['getMe']>(async () => ASHA),
    ...overrides,
  }
}

export function authSetup(options: { token?: string | null; api?: Partial<AuthApi> } = {}) {
  const storage = memoryStorage(options.token ? { 'krickbuzz.accessToken': options.token } : {})
  const tokens: TokenStore = createTokenStore({ storage, events: null })
  const api = fakeAuthApi(options.api)
  const store = new AuthStore({ api, tokens })
  return { store, tokens, storage, api }
}

export const httpError = (status: number, code: string, message = code, extra: Partial<ConstructorParameters<typeof ApiError>[0]> = {}) =>
  new ApiError({ kind: 'http', status, code, message, retryable: status >= 500 || status === 429, ...extra })

export const networkError = () => new ApiError({ kind: 'network', message: 'Could not reach the server', retryable: true })
