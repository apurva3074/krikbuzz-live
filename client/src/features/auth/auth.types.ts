/**
 * Authentication data as the backend sends it (server/src/modules/auth;
 * docs/authentication.md). The user is always exactly these five fields.
 */
export const USER_ROLES = ['FAN', 'ADMIN'] as const
export type UserRole = (typeof USER_ROLES)[number]

export interface AuthUser {
  id: string
  name: string
  email: string
  role: UserRole
  createdAt: string
}

/** POST /api/auth/signup (201) and POST /api/auth/login (200). */
export interface AuthResponse {
  token: string
  user: AuthUser
}

export interface LoginInput {
  email: string
  password: string
}

export interface SignupInput {
  name: string
  email: string
  password: string
}

/**
 * - unknown: a stored token is being checked (or the check could not reach
 *   the server: `restoreError` is set and `retry()` checks again; the token
 *   is kept, since it may well be valid);
 * - anonymous: no valid token; the public live match works as always;
 * - authenticated: a token the server accepted, and its user.
 */
export type AuthState =
  | { status: 'unknown'; restoreError: unknown | null }
  | { status: 'anonymous' }
  | { status: 'authenticated'; user: AuthUser; token: string }
