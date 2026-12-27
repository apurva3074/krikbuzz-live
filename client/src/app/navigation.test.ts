import { describe, expect, it } from 'vitest'
import { destinationHash, loginHash, matchHash, parseRoute, routeDestination, routeHash, signupHash } from './navigation'

describe('navigation', () => {
  it('sends no hash, #/ and unknown paths to Home', () => {
    expect(parseRoute('')).toEqual({ page: 'home' })
    expect(parseRoute('#/')).toEqual({ page: 'home' })
    expect(parseRoute('#/nowhere')).toEqual({ page: 'home' })
  })

  it('parses the Match Centre, its sections and one match', () => {
    expect(parseRoute('#/matches')).toEqual({ page: 'match', section: '/matches', matchId: null })
    expect(parseRoute('#/predictions')).toEqual({ page: 'match', section: '/predictions', matchId: null })
    expect(parseRoute('#/chat')).toEqual({ page: 'match', section: '/chat', matchId: null })
    expect(parseRoute('#/matches/demo')).toEqual({ page: 'match', section: '/matches', matchId: 'demo' })
    expect(parseRoute('#/matches/a%2Fb')).toEqual({ page: 'home' })
    expect(parseRoute(`#/matches/${'x'.repeat(65)}`)).toEqual({ page: 'home' })
  })

  it('parses the leaderboard, profile and admin pages', () => {
    expect(parseRoute('#/leaderboard')).toEqual({ page: 'leaderboard' })
    expect(parseRoute('#/profile')).toEqual({ page: 'profile' })
    expect(parseRoute('#/admin')).toEqual({ page: 'admin' })
  })

  it('round-trips every page through its hash', () => {
    for (const hash of ['#/', '#/matches', '#/matches/demo', '#/chat', '#/leaderboard', '#/profile', '#/admin', '#/login?next=%2Fadmin']) {
      expect(routeHash(parseRoute(hash))).toBe(hash)
    }
  })

  it('round-trips auth routes with their destination, and ignores unknown ones', () => {
    expect(parseRoute(loginHash('/matches'))).toEqual({ page: 'login', next: '/matches' })
    expect(parseRoute(loginHash('/matches/demo'))).toEqual({ page: 'login', next: '/matches/demo' })
    expect(parseRoute(signupHash('/profile'))).toEqual({ page: 'signup', next: '/profile' })
    expect(parseRoute('#/signup')).toEqual({ page: 'signup', next: '/' })
    expect(parseRoute('#/login?next=https%3A%2F%2Fevil.example')).toEqual({ page: 'login', next: '/' })
    expect(parseRoute('#/login?next=%2Fmatches%2F..%2F..')).toEqual({ page: 'login', next: '/' })
    expect(destinationHash('/')).toBe('#/')
    expect(destinationHash('/chat')).toBe('#/chat')
  })

  it('names the destination each route returns to', () => {
    expect(routeDestination({ page: 'home' })).toBe('/')
    expect(routeDestination({ page: 'match', section: '/chat', matchId: null })).toBe('/chat')
    expect(routeDestination({ page: 'match', section: '/matches', matchId: 'demo' })).toBe('/matches/demo')
    expect(routeDestination({ page: 'leaderboard' })).toBe('/leaderboard')
    expect(routeDestination({ page: 'login', next: '/predictions' })).toBe('/predictions')
  })

  it('links to one match, or to the Match Centre for an id the router cannot carry', () => {
    expect(matchHash('demo')).toBe('#/matches/demo')
    expect(matchHash('final 2026')).toBe('#/matches')
  })
})

describe('navSection', () => {
  it('marks Match Centre for all its routes, and each page for itself', async () => {
    const { navSection } = await import('./navigation')
    expect(navSection('/matches')).toBe('/matches')
    expect(navSection('/matches/demo')).toBe('/matches')
    expect(navSection('/chat')).toBe('/matches')
    expect(navSection('/leaderboard')).toBe('/leaderboard')
    expect(navSection('/')).toBe('/')
  })
})
