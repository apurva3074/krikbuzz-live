import { describe, expect, it } from 'vitest'
import { ApiError } from '../../api/http'
import { authErrorMessage, emailError, loginPasswordError, newPasswordError, serverFieldErrors, validateSignup } from './auth.validation'

describe('auth validation mirrors the backend', () => {
  it.each(['a@b.co', '  Asha@Example.COM  ', "o'neil+tag@sub.example.org"])('accepts the email %j', (email) => {
    expect(emailError(email)).toBeUndefined()
  })

  it.each([
    ['', 'Email is required'],
    ['not-an-email', 'Email must be a valid email address'],
    ['a@b', 'Email must be a valid email address'],
    ['a..b@example.com', 'Email must be a valid email address'],
    [`${'a'.repeat(250)}@x.com`, 'Email must be at most 254 characters'],
  ])('rejects the email %j', (email, message) => {
    expect(emailError(email)).toBe(message)
  })

  it('new passwords: at least 8 characters, counted in code points, at most 72 UTF-8 bytes, never trimmed', () => {
    expect(newPasswordError('1234567')).toBe('Password must be at least 8 characters')
    expect(newPasswordError('12345678')).toBeUndefined()
    expect(newPasswordError('😀😀😀😀😀😀😀')).toBe('Password must be at least 8 characters') // 7 code points, 28 bytes
    expect(newPasswordError('       x')).toBeUndefined()
    expect(newPasswordError('a'.repeat(72))).toBeUndefined()
    expect(newPasswordError('a'.repeat(73))).toBe('Password must be at most 72 bytes when UTF-8 encoded')
    expect(newPasswordError('é'.repeat(37))).toBe('Password must be at most 72 bytes when UTF-8 encoded') // 74 bytes
  })

  it('login passwords only need to be present and at most 72 bytes', () => {
    expect(loginPasswordError('')).toBe('Password is required')
    expect(loginPasswordError('short')).toBeUndefined()
    expect(loginPasswordError('a'.repeat(73))).toBe('Password must be at most 72 bytes when UTF-8 encoded')
  })

  it('signup also checks the name and the confirmation', () => {
    expect(validateSignup({ name: ' ', email: 'a@b.co', password: '12345678', confirmPassword: '1234567x' })).toEqual({
      name: 'Name is required',
      confirmPassword: 'Passwords do not match',
    })
    expect(validateSignup({ name: 'Asha', email: 'a@b.co', password: '12345678', confirmPassword: '12345678' })).toEqual({})
  })

  it('reads the backend field errors of a 400 VALIDATION_ERROR', () => {
    const error = new ApiError({
      kind: 'http',
      status: 400,
      code: 'VALIDATION_ERROR',
      message: 'Request validation failed',
      retryable: false,
      details: { formErrors: [], fieldErrors: { email: ['Email must be a valid email address'], other: ['x'] } },
    })
    expect(serverFieldErrors(error, ['email', 'password'] as const)).toEqual({ email: 'Email must be a valid email address' })
  })

  it('explains rate limiting with the server-provided delay', () => {
    const error = new ApiError({ kind: 'http', status: 429, code: 'TOO_MANY_REQUESTS', message: 'x', retryable: true, retryAfterMs: 600_000 })
    expect(authErrorMessage(error, 'login')).toBe('Too many failed login attempts. Try again in 10 minutes.')
  })
})
