/**
 * Client-side checks that mirror the backend's rules exactly
 * (server/src/modules/auth/auth.schemas.ts), so most mistakes are shown
 * before a request; the server stays the authority and its field errors are
 * shown the same way. Confirm-password is a form check only.
 */
import { isApiError } from '../../api/http'
import { isRecord } from '../../api/http'

export const NAME_MAX_LENGTH = 100
export const EMAIL_MAX_LENGTH = 254
export const PASSWORD_MIN_LENGTH = 8
export const PASSWORD_MAX_BYTES = 72

/** Zod 4's default email pattern, which the backend validates with. */
const EMAIL_PATTERN = /^(?!\.)(?!.*\.\.)([A-Za-z0-9_'+\-.]*)[A-Za-z0-9_+-]@([A-Za-z0-9][A-Za-z0-9-]*\.)+[A-Za-z]{2,}$/

export type FieldErrors<K extends string> = Partial<Record<K, string>>

/** Trimmed and lower-cased, as the backend stores it. */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase()
}

const utf8Bytes = (value: string) => new TextEncoder().encode(value).length

export function emailError(raw: string): string | undefined {
  const email = normalizeEmail(raw)
  if (email === '') return 'Email is required'
  if (email.length > EMAIL_MAX_LENGTH) return `Email must be at most ${EMAIL_MAX_LENGTH} characters`
  if (!EMAIL_PATTERN.test(email)) return 'Email must be a valid email address'
  return undefined
}

/** Signup: 8+ characters (code points), at most 72 bytes in UTF-8; never trimmed. */
export function newPasswordError(password: string): string | undefined {
  if (password === '') return 'Password is required'
  if ([...password].length < PASSWORD_MIN_LENGTH) return `Password must be at least ${PASSWORD_MIN_LENGTH} characters`
  if (utf8Bytes(password) > PASSWORD_MAX_BYTES) return `Password must be at most ${PASSWORD_MAX_BYTES} bytes when UTF-8 encoded`
  return undefined
}

/** Login: required, at most 72 bytes (no longer password can exist). */
export function loginPasswordError(password: string): string | undefined {
  if (password === '') return 'Password is required'
  if (utf8Bytes(password) > PASSWORD_MAX_BYTES) return `Password must be at most ${PASSWORD_MAX_BYTES} bytes when UTF-8 encoded`
  return undefined
}

export function nameError(raw: string): string | undefined {
  const name = raw.trim()
  if (name === '') return 'Name is required'
  if (name.length > NAME_MAX_LENGTH) return `Name must be at most ${NAME_MAX_LENGTH} characters`
  return undefined
}

export type LoginField = 'email' | 'password'
export type SignupField = 'name' | 'email' | 'password' | 'confirmPassword'

export function validateLogin(values: Record<LoginField, string>): FieldErrors<LoginField> {
  const errors: FieldErrors<LoginField> = {}
  const email = emailError(values.email)
  const password = loginPasswordError(values.password)
  if (email) errors.email = email
  if (password) errors.password = password
  return errors
}

export function validateSignup(values: Record<SignupField, string>): FieldErrors<SignupField> {
  const errors: FieldErrors<SignupField> = {}
  const name = nameError(values.name)
  const email = emailError(values.email)
  const password = newPasswordError(values.password)
  if (name) errors.name = name
  if (email) errors.email = email
  if (password) errors.password = password
  if (values.confirmPassword === '') errors.confirmPassword = 'Please confirm your password'
  else if (values.confirmPassword !== values.password) errors.confirmPassword = 'Passwords do not match'
  return errors
}

/** The backend's 400 VALIDATION_ERROR per-field messages (z.flattenError), for the given fields. */
export function serverFieldErrors<K extends string>(error: unknown, fields: readonly K[]): FieldErrors<K> {
  if (!isApiError(error) || error.code !== 'VALIDATION_ERROR' || !isRecord(error.details)) return {}
  const fieldErrors = error.details.fieldErrors
  if (!isRecord(fieldErrors)) return {}
  const result: FieldErrors<K> = {}
  for (const key of fields) {
    const messages = fieldErrors[key]
    if (Array.isArray(messages) && typeof messages[0] === 'string') result[key] = messages[0]
  }
  return result
}

/** A form-level message for an authentication request that failed. */
export function authErrorMessage(error: unknown, action: 'login' | 'signup'): string {
  if (!isApiError(error)) return 'Something went wrong. Please try again.'
  if (error.kind === 'network') return 'Could not reach the server. Check your connection and try again.'
  if (error.status === 429) {
    const seconds = error.retryAfterMs === null ? null : Math.ceil(error.retryAfterMs / 1000)
    const wait = seconds === null ? 'a while' : seconds >= 120 ? `${Math.ceil(seconds / 60)} minutes` : `${seconds} seconds`
    return `Too many failed login attempts. Try again in ${wait}.`
  }
  if (error.code === 'INVALID_CREDENTIALS') return 'Invalid email or password.'
  if (error.code === 'EMAIL_IN_USE') return 'An account with this email already exists.'
  if (error.code === 'VALIDATION_ERROR') return 'Please correct the highlighted fields.'
  if (error.status !== null && error.status >= 500) return 'The server had a problem. Please try again.'
  return action === 'login' ? 'Login failed. Please try again.' : 'Sign up failed. Please try again.'
}
