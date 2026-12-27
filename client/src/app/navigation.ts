/**
 * Minimal hash navigation (no router dependency):
 *
 * - `#/` (or no hash): Home, the match dashboard;
 * - `#/matches`: the Match Centre, following the first live match, and
 *   `#/matches/<id>` for one match; `#/predictions` and `#/chat` are
 *   sections of it;
 * - `#/leaderboard`, `#/profile` and `#/admin`;
 * - `#/login` and `#/signup`, with an optional `?next=` destination to
 *   return to afterwards.
 *
 * The page named by `next` stays mounted under the auth pages, so logging in
 * from the Match Centre never restarts the live WebSocket session.
 */
import { useSyncExternalStore } from 'react'

export type MatchSection = '/matches' | '/predictions' | '/chat'
export type PageDestination = '/leaderboard' | '/profile' | '/admin'
/** One match in the Match Centre. */
export type MatchDestination = `/matches/${string}`
export type Destination = '/' | MatchSection | MatchDestination | PageDestination
export const DESTINATIONS: readonly Destination[] = ['/', '/matches', '/predictions', '/chat', '/leaderboard', '/profile', '/admin']

export const HOME_HASH = '#/'
export const MATCHES_HASH = '#/matches'

/** The backend's match ids (matches.routes.ts MAX_MATCH_ID_LENGTH): kept to a safe, URL-clean alphabet. */
const MATCH_ID = /^[A-Za-z0-9_-]{1,64}$/

export type Route =
  | { page: 'home' }
  | { page: 'match'; section: MatchSection; matchId: string | null }
  | { page: 'leaderboard' }
  | { page: 'profile' }
  | { page: 'admin' }
  | { page: 'login'; next: Destination }
  | { page: 'signup'; next: Destination }

/** Only known in-app destinations are honoured (no arbitrary redirects). */
function destination(value: string | null): Destination {
  if (value === null) return '/'
  const known = DESTINATIONS.find((d) => d === value)
  if (known) return known
  const matchId = matchIdOf(value)
  return matchId === null ? '/' : matchDestination(matchId)
}

function matchIdOf(path: string): string | null {
  if (!path.startsWith('/matches/')) return null
  const id = path.slice('/matches/'.length)
  return MATCH_ID.test(id) ? id : null
}

/** The Match Centre destination for one match. Throws on an id the router would not accept. */
export function matchDestination(matchId: string): MatchDestination {
  if (!MATCH_ID.test(matchId)) throw new RangeError(`not a routable match id: ${JSON.stringify(matchId)}`)
  return `/matches/${matchId}`
}

export function parseRoute(hash: string): Route {
  const raw = hash.startsWith('#') ? hash.slice(1) : hash
  const [path = '', query = ''] = raw.split('?', 2)
  const next = destination(new URLSearchParams(query).get('next'))
  if (path === '/login') return { page: 'login', next }
  if (path === '/signup') return { page: 'signup', next }
  return destinationRoute(destination(path))
}

function destinationRoute(dest: Destination): Route {
  if (dest === '/') return { page: 'home' }
  if (dest === '/leaderboard') return { page: 'leaderboard' }
  if (dest === '/profile') return { page: 'profile' }
  if (dest === '/admin') return { page: 'admin' }
  if (dest === '/matches' || dest === '/predictions' || dest === '/chat') return { page: 'match', section: dest, matchId: null }
  return { page: 'match', section: '/matches', matchId: matchIdOf(dest) }
}

/** The in-app destination a route stands for (where the auth pages return to). */
export function routeDestination(route: Route): Destination {
  switch (route.page) {
    case 'home':
      return '/'
    case 'match':
      return route.matchId === null ? route.section : matchDestination(route.matchId)
    case 'login':
    case 'signup':
      return route.next
    default:
      return `/${route.page}`
  }
}

export function routeHash(route: Route): string {
  if (route.page === 'login' || route.page === 'signup') {
    return `#/${route.page}${route.next === '/' ? '' : `?next=${encodeURIComponent(route.next)}`}`
  }
  return destinationHash(routeDestination(route))
}

/** The hash of an in-app destination. */
export function destinationHash(destination: Destination): string {
  return destination === '/' ? HOME_HASH : `#${destination}`
}

/**
 * The Match Centre hash for one match; the Match Centre itself for an id the
 * router does not accept (the backend allows any 1–64 characters).
 */
export function matchHash(matchId: string): string {
  return MATCH_ID.test(matchId) ? destinationHash(matchDestination(matchId)) : MATCHES_HASH
}

export function loginHash(next: Destination = '/'): string {
  return routeHash({ page: 'login', next })
}

export function signupHash(next: Destination = '/'): string {
  return routeHash({ page: 'signup', next })
}

/** The pages of the site's navigation. */
export type NavDestination = '/' | '/matches' | PageDestination

/** The nav item a destination belongs to: every Match Centre route (sections, one match) marks "Match Centre". */
export function navSection(destination: Destination): NavDestination {
  if (destination === '/predictions' || destination === '/chat' || destination.startsWith('/matches')) return '/matches'
  return destination as NavDestination
}

export function navigate(hash: string): void {
  if (window.location.hash !== hash) window.location.hash = hash
}

const subscribe = (listener: () => void) => {
  window.addEventListener('hashchange', listener)
  return () => window.removeEventListener('hashchange', listener)
}

const getHash = () => window.location.hash

/** The current route; re-renders on every hash change. */
export function useRoute(): Route {
  return parseRoute(useSyncExternalStore(subscribe, getHash, getHash))
}
