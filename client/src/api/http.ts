import type { ApiErrorBody } from './types/errors'

/**
 * - `http`: the server answered with a non-2xx status.
 * - `network`: no response, or the connection broke while reading it.
 * - `invalid-response`: a 2xx response that is not valid JSON (for example a
 *   streamed response that was cut off) or not the expected shape.
 * - `aborted`: the caller's AbortSignal cancelled the request.
 */
export type ApiErrorKind = 'http' | 'network' | 'invalid-response' | 'aborted'

export interface ApiErrorInit {
  kind: ApiErrorKind
  message: string
  /** Whether repeating the same request may succeed. */
  retryable: boolean
  status?: number | null
  code?: string | null
  details?: unknown
  retryAfterMs?: number | null
  cause?: unknown
}

/** The only error type the HTTP client throws. */
export class ApiError extends Error {
  readonly kind: ApiErrorKind
  readonly retryable: boolean
  /** HTTP status, when a response was received. */
  readonly status: number | null
  /** `error.code` from the backend's error body, when present. */
  readonly code: string | null
  readonly details: unknown
  /** Delay the server asked for via Retry-After, in milliseconds. */
  readonly retryAfterMs: number | null

  constructor(init: ApiErrorInit) {
    super(init.message, { cause: init.cause })
    this.name = 'ApiError'
    this.kind = init.kind
    this.retryable = init.retryable
    this.status = init.status ?? null
    this.code = init.code ?? null
    this.details = init.details
    this.retryAfterMs = init.retryAfterMs ?? null
  }
}

export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 408, 429 and 5xx: the same idempotent request may succeed later. */
export function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500
}

/** Retry-After as delay-seconds or an HTTP date, in milliseconds; null when absent or invalid. */
export function parseRetryAfter(header: string | null, now: number = Date.now()): number | null {
  if (header === null) return null
  const value = header.trim()
  if (/^\d+$/.test(value)) return Number(value) * 1000
  // An HTTP date always names a day and month; this keeps Date.parse from
  // reading values such as "-5" as a year.
  if (!/[a-z]/i.test(value)) return null
  const date = Date.parse(value)
  if (Number.isNaN(date)) return null
  return Math.max(0, date - now)
}

function readErrorBody(data: unknown): ApiErrorBody['error'] | null {
  if (!isRecord(data) || !isRecord(data.error)) return null
  const { code, message, details } = data.error
  if (typeof code !== 'string' || typeof message !== 'string') return null
  return details === undefined ? { code, message } : { code, message, details }
}

function tryParseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

/** Validates the decoded JSON and returns it typed; throws when it has an unexpected shape. */
export type ResponseParser<T> = (data: unknown) => T

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'

export interface RequestOptions {
  method?: HttpMethod
  /** Sent as JSON. */
  body?: unknown
  headers?: Readonly<Record<string, string>>
  signal?: AbortSignal
}

export interface HttpClient {
  request<T>(path: string, parse: ResponseParser<T>, options?: RequestOptions): Promise<T>
  get<T>(path: string, parse: ResponseParser<T>, options?: Pick<RequestOptions, 'headers' | 'signal'>): Promise<T>
}

export interface HttpClientOptions {
  /** Prepended to every path; '' for same-origin requests. No trailing slash. */
  baseUrl: string
  /** Defaults to the global fetch, looked up on each call. */
  fetch?: typeof fetch
  /**
   * The access token to send, read on every request; null (or no provider)
   * sends no Authorization header, exactly as before. A caller-supplied
   * Authorization header always wins and is never replaced.
   */
  getToken?: () => string | null
  /**
   * Called when a request that carried the provider's token is answered
   * 401, with the response's error code (`UNAUTHENTICATED` means the token
   * is expired or no longer valid; `INVALID_CREDENTIALS` is a wrong password
   * and says nothing about the token). Nothing is retried (there are no
   * refresh tokens); the request still rejects with its ApiError.
   */
  onUnauthorized?: (token: string, code: string | null) => void
}

function hasHeader(headers: Readonly<Record<string, string>> | undefined, name: string): boolean {
  if (headers === undefined) return false
  const lower = name.toLowerCase()
  return Object.keys(headers).some((key) => key.toLowerCase() === lower)
}

export function createHttpClient(options: HttpClientOptions): HttpClient {
  const baseUrl = options.baseUrl.replace(/\/+$/, '')
  const doFetch: typeof fetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init))

  function abortedError(signal: AbortSignal | undefined, cause: unknown): ApiError {
    return new ApiError({
      kind: 'aborted',
      message: 'The request was cancelled.',
      retryable: false,
      cause: signal?.reason ?? cause,
    })
  }

  function wasAborted(signal: AbortSignal | undefined, error: unknown): boolean {
    return signal?.aborted === true || (error instanceof DOMException && error.name === 'AbortError')
  }

  async function request<T>(path: string, parse: ResponseParser<T>, requestOptions: RequestOptions = {}): Promise<T> {
    if (!path.startsWith('/')) throw new TypeError(`API path must start with "/", got "${path}"`)
    const { method = 'GET', body, headers, signal } = requestOptions
    const label = `${method} ${path}`

    if (signal?.aborted) throw abortedError(signal, undefined)

    const token = hasHeader(headers, 'Authorization') ? null : (options.getToken?.() ?? null)

    let response: Response
    try {
      response = await doFetch(`${baseUrl}${path}`, {
        method,
        headers: {
          Accept: 'application/json',
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
          ...(token === null ? {} : { Authorization: `Bearer ${token}` }),
          ...headers,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal,
      })
    } catch (error) {
      if (wasAborted(signal, error)) throw abortedError(signal, error)
      throw new ApiError({
        kind: 'network',
        message: `Could not reach the server (${label}). Check your connection.`,
        retryable: true,
        cause: error,
      })
    }

    const status = response.status
    const retryAfterMs = parseRetryAfter(response.headers.get('Retry-After'))

    let text: string
    try {
      text = await response.text()
    } catch (error) {
      if (wasAborted(signal, error)) throw abortedError(signal, error)
      throw new ApiError({
        kind: 'network',
        message: `The connection was interrupted while reading the response (${label}).`,
        retryable: true,
        status,
        retryAfterMs,
        cause: error,
      })
    }

    if (!response.ok) {
      const errorBody = readErrorBody(tryParseJson(text))
      if (status === 401 && token !== null) options.onUnauthorized?.(token, errorBody?.code ?? null)
      throw new ApiError({
        kind: 'http',
        message: errorBody?.message ?? `Request failed with HTTP ${status} (${label}).`,
        retryable: isRetryableStatus(status),
        status,
        code: errorBody?.code ?? null,
        details: errorBody?.details,
        retryAfterMs,
      })
    }

    let data: unknown
    try {
      data = JSON.parse(text)
    } catch (error) {
      // An interrupted streamed response arrives as truncated JSON.
      throw new ApiError({
        kind: 'invalid-response',
        message: `The server's response was not valid JSON and may have been interrupted (${label}).`,
        retryable: true,
        status,
        cause: error,
      })
    }

    try {
      return parse(data)
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      throw new ApiError({
        kind: 'invalid-response',
        message: `Unexpected response from the server (${label}): ${reason}`,
        retryable: false,
        status,
        cause: error,
      })
    }
  }

  return {
    request,
    get: (path, parse, getOptions = {}) => request(path, parse, { ...getOptions, method: 'GET' }),
  }
}
