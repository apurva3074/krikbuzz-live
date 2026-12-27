import { httpClient } from '../../api/client'
import type { HttpClient } from '../../api/http'
import { field, readOneOf, readRecord, readString } from '../../api/validate'
import { type AuthResponse, type AuthUser, type LoginInput, type SignupInput, USER_ROLES } from './auth.types'

export function parseAuthUser(value: unknown, path = 'user'): AuthUser {
  const record = readRecord(value, path)
  const get = (key: string) => field(record, key, path)
  return {
    id: readString(get('id'), `${path}.id`, { nonEmpty: true }),
    name: readString(get('name'), `${path}.name`, { nonEmpty: true }),
    email: readString(get('email'), `${path}.email`, { nonEmpty: true }),
    role: readOneOf(get('role'), `${path}.role`, USER_ROLES),
    createdAt: readString(get('createdAt'), `${path}.createdAt`, { nonEmpty: true }),
  }
}

export function parseAuthResponse(value: unknown): AuthResponse {
  const record = readRecord(value, 'response')
  const token = readString(field(record, 'token', 'response'), 'response.token', { nonEmpty: true })
  // A JWT is three base64url segments; anything else cannot be a token from this backend.
  if (!/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) throw new Error('response.token is not a JWT')
  return { token, user: parseAuthUser(field(record, 'user', 'response'), 'response.user') }
}

export function parseMeResponse(value: unknown): AuthUser {
  const record = readRecord(value, 'response')
  return parseAuthUser(field(record, 'user', 'response'), 'response.user')
}

/** `POST /api/auth/login`. Rejects with ApiError (401 INVALID_CREDENTIALS, 429 TOO_MANY_REQUESTS, 400, network…). */
export function login(input: LoginInput, client: HttpClient = httpClient): Promise<AuthResponse> {
  return client.request('/api/auth/login', parseAuthResponse, { method: 'POST', body: input })
}

/** `POST /api/auth/signup`. Rejects with ApiError (409 EMAIL_IN_USE, 400 VALIDATION_ERROR, network…). */
export function signup(input: SignupInput, client: HttpClient = httpClient): Promise<AuthResponse> {
  return client.request('/api/auth/signup', parseAuthResponse, { method: 'POST', body: input })
}

/**
 * `GET /api/auth/me` with an explicit token (the one being checked), so a
 * 401 here is handled by the caller, not by the client's token provider.
 */
export function getMe(token: string, options: { signal?: AbortSignal } = {}, client: HttpClient = httpClient): Promise<AuthUser> {
  return client.get('/api/auth/me', parseMeResponse, { signal: options.signal, headers: { Authorization: `Bearer ${token}` } })
}
