import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AuthProvider } from '../features/auth/AuthProvider'
import { ASHA, TOKEN, authSetup } from '../test/fixtures/auth'
import { SiteHeader } from './SiteHeader'

beforeEach(() => {
  window.location.hash = '#/matches'
})
afterEach(() => {
  window.location.hash = ''
})

function renderHeader(options: Parameters<typeof authSetup>[0] = { token: null }) {
  const { store } = authSetup(options)
  render(
    <AuthProvider store={store}>
      <SiteHeader checkHealth={() => Promise.resolve({ status: 'ok' })} />
    </AuthProvider>,
  )
}

describe('SiteHeader', () => {
  it('shows the logo, the main links with the current page marked, and the account links', () => {
    renderHeader()
    expect(screen.getByRole('heading', { level: 1, name: 'Krickbuzz' })).toBeInTheDocument()
    const main = screen.getByRole('navigation', { name: 'Main' })
    expect(within(main).getByRole('link', { name: /Match Centre/ })).toHaveAttribute('aria-current', 'page')
    expect(within(main).getByRole('link', { name: 'Leaderboard' })).toHaveAttribute('href', '#/leaderboard')
    expect(within(main).getByRole('link', { name: 'Profile' })).toHaveAttribute('href', '#/profile')
    expect(within(main).queryByRole('link', { name: 'Admin' })).not.toBeInTheDocument()
    expect(within(screen.getByRole('navigation', { name: 'Account' })).getByRole('link', { name: 'Login' })).toHaveAttribute(
      'href',
      '#/login?next=%2Fmatches',
    )
  })

  it('opens the menu panel, closes it with Escape and returns focus to the menu button', async () => {
    renderHeader()
    const button = screen.getByRole('button', { name: 'Open menu' })
    await userEvent.click(button)

    const menu = screen.getByRole('dialog', { name: 'Menu' })
    expect(button).toHaveAttribute('aria-expanded', 'true')
    expect(within(menu).getByRole('button', { name: 'Close menu' })).toHaveFocus()
    expect(within(menu).getByRole('link', { name: 'Home' })).toHaveAttribute('href', '#/')
    expect(within(menu).getByRole('link', { name: 'Join free' })).toHaveAttribute('href', '#/signup?next=%2Fmatches')

    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: 'Menu' })).not.toBeInTheDocument()
    expect(button).toHaveFocus()
  })

  it('closes the menu when one of its links is followed', async () => {
    renderHeader()
    await userEvent.click(screen.getByRole('button', { name: 'Open menu' }))
    await userEvent.click(within(screen.getByRole('dialog', { name: 'Menu' })).getByRole('link', { name: 'Leaderboard' }))
    expect(screen.queryByRole('dialog', { name: 'Menu' })).not.toBeInTheDocument()
    expect(window.location.hash).toBe('#/leaderboard')
  })

  it('marks Match Centre for one match and its sections', () => {
    window.location.hash = '#/matches/demo'
    renderHeader()
    expect(within(screen.getByRole('navigation', { name: 'Main' })).getByRole('link', { name: /Match Centre/ })).toHaveAttribute('aria-current', 'page')
  })

  it('shows the Admin link to admins only', async () => {
    renderHeader({ token: TOKEN, api: { getMe: async () => ({ ...ASHA, role: 'ADMIN' }) } })
    const main = screen.getByRole('navigation', { name: 'Main' })
    expect(await within(main).findByRole('link', { name: 'Admin' })).toHaveAttribute('href', '#/admin')
  })
})
