import { createContext } from 'react'
import type { AuthState, AuthUser, LoginInput, SignupInput } from './auth.types'

export interface AuthContextValue {
  state: AuthState
  login(input: LoginInput): Promise<AuthUser>
  signup(input: SignupInput): Promise<AuthUser>
  logout(): void
  /** Check the stored token again after the startup check could not reach the server. */
  retry(): void
}

export const AuthContext = createContext<AuthContextValue | null>(null)
