/**
 * Minimal hash navigation (no router dependency): the public match page is
 * `#/` (or no hash), the auth pages are `#/login` and `#/signup`, with an
 * optional `?next=` destination to return to afterwards. The match page
 * stays mounted under the auth pages, so moving between them never
 * restarts the live WebSocket session.
 */
import { useSyncExternalStore } from 'react'

export type Destination = '/' | '/predictions' | '/chat'
export const DESTINATIONS: readonly Destination[] = ['/', '/predictions', '/chat']

export type Route =
  | { page: 'match'; section: Destination }
  | { page: 'login'; next: Destination }
  | { page: 'signup'; next: Destination }

/** Only known in-app destinations are honoured (no arbitrary redirects). */
function destination(value: string | null): Destination {
  return DESTINATIONS.find((d) => d === value) ?? '/'
}

export function parseRoute(hash: string): Route {
  const raw = hash.startsWith('#') ? hash.slice(1) : hash
  const [path = '', query = ''] = raw.split('?', 2)
  const next = destination(new URLSearchParams(query).get('next'))
  if (path === '/login') return { page: 'login', next }
  if (path === '/signup') return { page: 'signup', next }
  return { page: 'match', section: destination(path === '' ? '/' : path) }
}

export function routeHash(route: Route): string {
  if (route.page === 'match') return `#${route.section}`
  return `#/${route.page}${route.next === '/' ? '' : `?next=${encodeURIComponent(route.next)}`}`
}

export function loginHash(next: Destination = '/'): string {
  return routeHash({ page: 'login', next })
}

export function signupHash(next: Destination = '/'): string {
  return routeHash({ page: 'signup', next })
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
