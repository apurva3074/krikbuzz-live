/**
 * Typed, validated frontend configuration.
 *
 * Only VITE_-prefixed variables reach the browser bundle, and everything in
 * them is public: never put secrets here.
 *
 * - VITE_API_BASE_URL: origin (optionally with a path prefix) that REST paths
 *   such as `/api/health` are appended to. Unset = same origin, which in
 *   development is the Vite dev server proxying `/api` to the backend.
 * - VITE_WS_BASE_URL: ws:// or wss:// origin that `/ws` is appended to.
 *   Unset = the page's own host, with wss: on https pages and ws: otherwise.
 */

export interface AppConfig {
  /** Prefix for REST requests, without a trailing slash. '' means same origin. */
  readonly apiBaseUrl: string
  /** ws:// or wss:// base for the live socket, without a trailing slash. */
  readonly wsBaseUrl: string
}

export interface RawEnv {
  readonly VITE_API_BASE_URL?: string
  readonly VITE_WS_BASE_URL?: string
}

/** The parts of `window.location` the defaults are derived from. */
export type PageLocation = Pick<Location, 'protocol' | 'host'>

export class ConfigError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ConfigError'
  }
}

function isBlank(value: string | undefined): value is undefined {
  return value === undefined || value.trim() === ''
}

function withoutTrailingSlash(value: string): string {
  return value.replace(/\/+$/, '')
}

function parseAbsoluteUrl(name: string, value: string, protocols: readonly string[]): string {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new ConfigError(`${name} must be an absolute URL (${protocols.join(' or ')}), got "${value}"`)
  }
  if (!protocols.includes(url.protocol)) {
    throw new ConfigError(`${name} must use ${protocols.join(' or ')}, got "${value}"`)
  }
  if (url.search !== '' || url.hash !== '' || url.username !== '' || url.password !== '') {
    throw new ConfigError(`${name} must not contain credentials, a query or a fragment, got "${value}"`)
  }
  return withoutTrailingSlash(`${url.protocol}//${url.host}${url.pathname}`)
}

export function parseApiBaseUrl(value: string | undefined): string {
  if (isBlank(value)) return ''
  const trimmed = value.trim()
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    if (/[?#]/.test(trimmed)) {
      throw new ConfigError(`VITE_API_BASE_URL must not contain a query or a fragment, got "${trimmed}"`)
    }
    return withoutTrailingSlash(trimmed)
  }
  return parseAbsoluteUrl('VITE_API_BASE_URL', trimmed, ['http:', 'https:'])
}

export function parseWsBaseUrl(value: string | undefined, location: PageLocation): string {
  if (isBlank(value)) {
    const scheme = location.protocol === 'https:' ? 'wss:' : 'ws:'
    return `${scheme}//${location.host}`
  }
  return parseAbsoluteUrl('VITE_WS_BASE_URL', value.trim(), ['ws:', 'wss:'])
}

export function loadConfig(raw: RawEnv, location: PageLocation): AppConfig {
  return Object.freeze({
    apiBaseUrl: parseApiBaseUrl(raw.VITE_API_BASE_URL),
    wsBaseUrl: parseWsBaseUrl(raw.VITE_WS_BASE_URL, location),
  })
}

/** The application's configuration, validated once at startup. */
export const appConfig: AppConfig = loadConfig(import.meta.env, window.location)
