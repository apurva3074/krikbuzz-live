import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ApiError } from '../../../api/http'
import { ASHA, authSetup, httpError, networkError } from '../../../test/fixtures/auth'
import { AuthProvider } from '../AuthProvider'
import type { AuthApi } from '../authStore'
import { LoginPage } from './LoginPage'
import { SignupPage } from './SignupPage'

beforeEach(() => {
  window.location.hash = '#/login'
})
afterEach(() => {
  window.location.hash = ''
})

function renderPage(page: 'login' | 'signup', api: Partial<AuthApi> = {}, next: '/' | '/predictions' = '/') {
  const setup = authSetup({ api })
  render(<AuthProvider store={setup.store}>{page === 'login' ? <LoginPage next={next} /> : <SignupPage next={next} />}</AuthProvider>)
  return setup
}

const type = (label: RegExp | string, text: string) => userEvent.type(screen.getByLabelText(label, { selector: 'input' }), text)

describe('LoginPage', () => {
  it('has email, password with a visibility toggle, a login button and a link to signup', async () => {
    renderPage('login')
    expect(screen.getByRole('heading', { name: 'Log in' })).toBeInTheDocument()
    const password = screen.getByLabelText('Password', { selector: 'input' })
    expect(password).toHaveAttribute('type', 'password')
    await userEvent.click(screen.getByRole('button', { name: 'Show password' }))
    expect(password).toHaveAttribute('type', 'text')
    await userEvent.click(screen.getByRole('button', { name: 'Hide password' }))
    expect(password).toHaveAttribute('type', 'password')
    expect(screen.getByRole('link', { name: 'Sign up' })).toHaveAttribute('href', '#/signup')
  })

  it('validates inline before sending anything', async () => {
    const { api } = renderPage('login')
    await type('Email', 'not-an-email')
    await userEvent.click(screen.getByRole('button', { name: 'Log in' }))
    expect(screen.getByText('Email must be a valid email address')).toBeInTheDocument()
    expect(screen.getByText('Password is required')).toBeInTheDocument()
    expect(screen.getByLabelText('Email')).toHaveAttribute('aria-invalid', 'true')
    expect(api.login).not.toHaveBeenCalled()
  })

  it('logs in, stores the token, and returns to the intended destination', async () => {
    let finish!: () => void
    const { store, storage } = renderPage(
      'login',
      { login: () => new Promise((resolve) => (finish = () => resolve({ token: 'h.p.s', user: ASHA }))) },
      '/predictions',
    )
    await type('Email', 'asha@example.com')
    await type('Password', 'secret-password')
    await userEvent.click(screen.getByRole('button', { name: 'Log in' }))
    expect(screen.getByRole('button', { name: /Logging in/ })).toBeDisabled() // loading state
    await act(async () => finish())
    expect(store.getSnapshot()).toMatchObject({ status: 'authenticated', user: ASHA })
    expect(storage.data.get('krickbuzz.accessToken')).toBe('h.p.s')
    expect(window.location.hash).toBe('#/predictions')
  })

  it.each([
    ['invalid credentials', httpError(401, 'INVALID_CREDENTIALS'), 'Invalid email or password.'],
    [
      'rate limiting',
      new ApiError({ kind: 'http', status: 429, code: 'TOO_MANY_REQUESTS', message: 'x', retryable: true, retryAfterMs: 45_000 }),
      'Too many failed login attempts. Try again in 45 seconds.',
    ],
    ['a network failure', networkError(), 'Could not reach the server. Check your connection and try again.'],
  ])('shows %s and stays on the page', async (_label, error, message) => {
    const { store } = renderPage('login', { login: async () => Promise.reject(error) })
    await type('Email', 'asha@example.com')
    await type('Password', 'wrong-password')
    await userEvent.click(screen.getByRole('button', { name: 'Log in' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(message)
    expect(store.getSnapshot()).toEqual({ status: 'anonymous' })
    expect(window.location.hash).toBe('#/login')
    expect(screen.getByRole('button', { name: 'Log in' })).toBeEnabled()
  })

  it('shows server field errors from a 400', async () => {
    const error = new ApiError({
      kind: 'http',
      status: 400,
      code: 'VALIDATION_ERROR',
      message: 'Request validation failed',
      retryable: false,
      details: { fieldErrors: { password: ['Password must be at most 72 bytes when UTF-8 encoded'] } },
    })
    renderPage('login', { login: async () => Promise.reject(error) })
    await type('Email', 'asha@example.com')
    await type('Password', 'x')
    await userEvent.click(screen.getByRole('button', { name: 'Log in' }))
    expect(await screen.findByText('Password must be at most 72 bytes when UTF-8 encoded')).toBeInTheDocument()
  })
})

describe('SignupPage', () => {
  async function fill(values: { name?: string; email?: string; password?: string; confirm?: string }) {
    if (values.name) await type('Name', values.name)
    if (values.email) await type('Email', values.email)
    if (values.password) await type('Password', values.password)
    if (values.confirm) await type('Confirm password', values.confirm)
  }

  it('has name, email, password, confirmation with toggles, a signup button and a link to login', () => {
    renderPage('signup')
    for (const label of ['Name', 'Email', 'Password', 'Confirm password']) expect(screen.getByLabelText(label, { selector: 'input' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Show password' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Show confirm password' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Log in' })).toHaveAttribute('href', '#/login')
  })

  it('validates inline: short password and a mismatched confirmation', async () => {
    const { api } = renderPage('signup')
    await fill({ name: 'Asha', email: 'asha@example.com', password: 'short', confirm: 'shorter' })
    await userEvent.click(screen.getByRole('button', { name: 'Sign up' }))
    expect(screen.getByText('Password must be at least 8 characters')).toBeInTheDocument()
    expect(screen.getByText('Passwords do not match')).toBeInTheDocument()
    expect(api.signup).not.toHaveBeenCalled()
  })

  it('signs up, stores the token and returns to the public match page', async () => {
    const { store, storage, api } = renderPage('signup')
    await fill({ name: 'Asha', email: 'asha@example.com', password: 'secret-password', confirm: 'secret-password' })
    await userEvent.click(screen.getByRole('button', { name: 'Sign up' }))
    expect(api.signup).toHaveBeenCalledWith({ name: 'Asha', email: 'asha@example.com', password: 'secret-password' })
    expect(store.getSnapshot()).toMatchObject({ status: 'authenticated' })
    expect(storage.data.get('krickbuzz.accessToken')).toBeDefined()
    expect(window.location.hash).toBe('#/')
  })

  it('shows a duplicate email on the email field', async () => {
    renderPage('signup', { signup: async () => Promise.reject(httpError(409, 'EMAIL_IN_USE')) })
    await fill({ name: 'Asha', email: 'asha@example.com', password: 'secret-password', confirm: 'secret-password' })
    await userEvent.click(screen.getByRole('button', { name: 'Sign up' }))
    expect(await screen.findByText('An account with this email already exists')).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('An account with this email already exists.')
    expect(window.location.hash).toBe('#/login')
  })

  it('shows a server-side invalid email and a network failure', async () => {
    const invalid = new ApiError({
      kind: 'http',
      status: 400,
      code: 'VALIDATION_ERROR',
      message: 'Request validation failed',
      retryable: false,
      details: { fieldErrors: { email: ['Email must be a valid email address'] } },
    })
    let fail: ApiError = invalid
    renderPage('signup', { signup: async () => Promise.reject(fail) })
    await fill({ name: 'Asha', email: 'asha@example.com', password: 'secret-password', confirm: 'secret-password' })
    await userEvent.click(screen.getByRole('button', { name: 'Sign up' }))
    expect(await screen.findByText('Email must be a valid email address')).toBeInTheDocument()
    fail = networkError()
    await userEvent.click(screen.getByRole('button', { name: 'Sign up' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not reach the server.')
  })
})
