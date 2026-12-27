/**
 * AuthStore: the application's authentication state, kept apart from the
 * live-match state (which never depends on it). Framework independent; the
 * React provider (AuthProvider.tsx) exposes it through useAuth().
 *
 * Startup (start()):
 * 1. No stored token → anonymous.
 * 2. A stored token → unknown while GET /api/auth/me checks it:
 *    - 200 → authenticated with the returned user;
 *    - 401 → the token is invalid or expired: removed → anonymous;
 *    - anything else (network failure, 5xx, unreadable response) → still
 *      unknown with `restoreError`; the token is KEPT (it may be valid) and
 *      retry() checks again.
 *
 * Login and signup store the returned token and user. Logout removes the
 * token: there is no server call and no refresh token. A 401 from any
 * request that carried the token (the HTTP client's onUnauthorized) and a
 * token removed in another tab also end the session (→ anonymous).
 *
 * Nothing here touches the live WebSocket: the live match is public and its
 * session is unaffected by logging in or out.
 */
import { isApiError } from '../../api/http'
import * as authApi from './auth.api'
import type { AuthResponse, AuthState, AuthUser, LoginInput, SignupInput } from './auth.types'
import { normalizeEmail } from './auth.validation'
import type { TokenStore } from './tokenStorage'

export interface AuthApi {
  login(input: LoginInput): Promise<AuthResponse>
  signup(input: SignupInput): Promise<AuthResponse>
  getMe(token: string, options: { signal?: AbortSignal }): Promise<AuthUser>
}

export const defaultAuthApi: AuthApi = {
  login: (input) => authApi.login(input),
  signup: (input) => authApi.signup(input),
  getMe: (token, options) => authApi.getMe(token, options),
}

const UNKNOWN: AuthState = Object.freeze({ status: 'unknown', restoreError: null })
const ANONYMOUS: AuthState = Object.freeze({ status: 'anonymous' })

export class AuthStore {
  private readonly api: AuthApi
  private readonly tokens: TokenStore
  private state: AuthState = UNKNOWN
  private readonly listeners = new Set<() => void>()
  private restore: AbortController | null = null
  private started = false
  private unsubscribeTokens: (() => void) | null = null

  constructor(options: { api?: AuthApi; tokens: TokenStore }) {
    this.api = options.api ?? defaultAuthApi
    this.tokens = options.tokens
  }

  /** For useSyncExternalStore (bound, stable identity). */
  readonly getSnapshot = (): AuthState => this.state

  /** For useSyncExternalStore (bound, stable identity). */
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /** Reads the stored token and checks it. Idempotent. */
  start(): void {
    if (this.started) return
    this.started = true
    this.unsubscribeTokens = this.tokens.subscribe(() => this.onTokenChanged())
    this.restoreSession()
  }

  /** After a failed startup check: check the stored token again. */
  retry(): void {
    if (this.state.status === 'unknown') this.restoreSession()
  }

  async login(input: LoginInput): Promise<AuthUser> {
    const response = await this.api.login({ email: normalizeEmail(input.email), password: input.password })
    return this.establish(response)
  }

  async signup(input: SignupInput): Promise<AuthUser> {
    const response = await this.api.signup({ name: input.name.trim(), email: normalizeEmail(input.email), password: input.password })
    return this.establish(response)
  }

  /** Removes the token and forgets the user. Never affects the live match session. */
  logout(): void {
    this.cancelRestore()
    this.set(ANONYMOUS)
    this.tokens.clear()
  }

  /** Stops listening; for tests and unmounting. */
  dispose(): void {
    this.cancelRestore()
    this.unsubscribeTokens?.()
    this.unsubscribeTokens = null
    this.listeners.clear()
  }

  // -------------------------------------------------------------------------

  private establish(response: AuthResponse): AuthUser {
    this.cancelRestore()
    // State first, so the token-change notification below finds it already in place.
    this.set({ status: 'authenticated', user: response.user, token: response.token })
    this.tokens.set(response.token)
    return response.user
  }

  private restoreSession(): void {
    this.cancelRestore()
    const token = this.tokens.get()
    if (token === null) {
      this.set(ANONYMOUS)
      return
    }
    this.set(UNKNOWN)
    const controller = new AbortController()
    this.restore = controller
    this.api.getMe(token, { signal: controller.signal }).then(
      (user) => {
        if (this.restore !== controller) return
        this.restore = null
        this.set({ status: 'authenticated', user, token })
      },
      (error: unknown) => {
        if (this.restore !== controller) return
        this.restore = null
        if (isApiError(error) && error.status === 401) {
          // Invalid, expired, or its user is gone: this token can never work again.
          if (this.tokens.get() === token) this.tokens.clear()
          this.set(ANONYMOUS)
          return
        }
        this.set({ status: 'unknown', restoreError: error })
      },
    )
  }

  /** The stored token changed: cleared (logout, a 401, another tab) or replaced in another tab. */
  private onTokenChanged(): void {
    const stored = this.tokens.get()
    const current = this.state.status === 'authenticated' ? this.state.token : null
    if (stored === current) return
    if (stored === null) {
      this.cancelRestore()
      this.set(ANONYMOUS)
      return
    }
    this.restoreSession() // another tab logged in: check its token
  }

  private cancelRestore(): void {
    this.restore?.abort()
    this.restore = null
  }

  private set(next: AuthState): void {
    if (next === this.state) return
    this.state = next
    for (const listener of [...this.listeners]) listener()
  }
}
