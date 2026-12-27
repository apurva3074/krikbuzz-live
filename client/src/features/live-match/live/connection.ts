/**
 * LiveConnection: one match's WebSocket, reconnected with bounded backoff.
 *
 * It is only a transport. It never interprets cricket and never advances a
 * cursor: on every (re)connection it asks `resumeFrom()` for the `since` to
 * use (the live state's cursor, or null for a fresh snapshot) and forwards
 * every valid server message to `onMessage`.
 *
 * One socket at a time. Each socket gets a generation number, and its
 * handlers are detached when it is replaced or closed; a callback from an
 * older socket is ignored, so a stale connection can never deliver.
 */
import { backoffDelay, DEFAULT_RECONNECT_POLICY, type BackoffPolicy } from './backoff'
import { CLOSE_CODES, closeAction, liveSocketUrl, parseServerMessage, type ProtocolError, type ServerMessage } from './protocol'

/** The parts of the browser WebSocket this class uses. */
export interface WebSocketLike {
  onopen: ((event: Event) => void) | null
  onmessage: ((event: MessageEvent) => void) | null
  onclose: ((event: CloseEvent) => void) | null
  onerror: ((event: Event) => void) | null
  close(code?: number, reason?: string): void
}

export type WebSocketFactory = (url: string) => WebSocketLike

/** Online/offline signal; by default the browser's `navigator.onLine` and `online` event. */
export interface NetworkMonitor {
  isOnline(): boolean
  onOnline(listener: () => void): () => void
}

export interface CloseInfo {
  code: number
  reason: string
  wasClean: boolean
}

/**
 * - protocol-error: the server's messages could not be used: repeated
 *   protocol violations (see maxProtocolViolations), or failWithProtocolError().
 */
export type StopReason = 'disconnected' | 'match-not-found' | 'client-error' | 'retries-exhausted' | 'protocol-error'

/**
 * What the connection did about a protocol error:
 * - forwarded: nothing; the socket stays open and the error is the caller's to handle
 *   (unreadable frames and invalid balls after the connection is announced, unknown types).
 * - connection-reset: a protocol violation; the socket was closed and is being
 *   reconnected with backoff (or the connection stopped with protocol-error).
 */
export type ProtocolErrorDisposition = 'forwarded' | 'connection-reset'

export type ConnectionStatus =
  | { kind: 'idle' }
  /** Opening a socket. `since` null: a fresh connection (expects `ready`). */
  | { kind: 'connecting'; since: number | null }
  /** Open, waiting for `ready` (fresh) or `resumed` (after the replay). */
  | { kind: 'syncing'; since: number | null }
  | { kind: 'live' }
  /** Waiting `delayMs` before retry number `attempt`, or for the network when offline. */
  | { kind: 'reconnecting'; attempt: number; delayMs: number; waitingForNetwork: boolean; lastClose: CloseInfo }
  | { kind: 'stopped'; reason: StopReason; lastClose: CloseInfo | null; protocolError?: ProtocolError }

export interface LiveConnectionOptions {
  matchId: string
  /** ws:// or wss:// base (appConfig.wsBaseUrl). */
  wsBaseUrl: string
  /** `since` for the next connection: the last applied seq, or null to start from a `ready` snapshot. */
  resumeFrom: () => number | null
  onMessage: (message: ServerMessage) => void
  onStatus?: (status: ConnectionStatus) => void
  onProtocolError?: (error: ProtocolError, disposition: ProtocolErrorDisposition) => void
  createSocket?: WebSocketFactory
  policy?: Partial<BackoffPolicy>
  random?: () => number
  /** Consecutive 1011 closes resuming from the same `since` before reconnecting fresh (docs/realtime.md). */
  maxInternalErrorResumes?: number
  /** null disables online/offline handling. */
  network?: NetworkMonitor | null
  /**
   * Protocol violations in a row (with no connection going live in between)
   * before stopping with protocol-error. A violation is the server breaking
   * the protocol: a deterministic fault will repeat on every reconnect, so a
   * few attempts tell a one-off (e.g. a proxy hiccup) from a broken stream.
   */
  maxProtocolViolations?: number
}

export const DEFAULT_MAX_INTERNAL_ERROR_RESUMES = 3
export const DEFAULT_MAX_PROTOCOL_VIOLATIONS = 3

/**
 * Whether a protocol error breaks the connection (close and reconnect)
 * rather than being forwarded:
 * - an invalid `ready` or `resumed`: there is no usable snapshot or replay boundary;
 * - before the connection is announced, any unreadable frame (it may have
 *   been the `ready`/`resumed` itself), and on a fresh connection an invalid ball
 *   (a ball before `ready`).
 * Unknown types are never a violation: the server may add message types.
 * Unexpected messages are handled separately (always violations).
 */
export function isProtocolViolation(error: ProtocolError, connection: { fresh: boolean; announced: boolean }): boolean {
  if (error.kind === 'unknown-type') return false
  if (error.kind === 'unexpected-message') return true
  if (error.kind === 'invalid-message' && (error.messageType === 'ready' || error.messageType === 'resumed')) return true
  if (connection.announced) return false
  if (error.kind === 'invalid-message' && error.messageType === 'ball') return connection.fresh
  return true
}

export function browserNetwork(): NetworkMonitor | null {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return null
  return {
    isOnline: () => navigator.onLine !== false,
    onOnline(listener) {
      window.addEventListener('online', listener)
      return () => window.removeEventListener('online', listener)
    },
  }
}

const defaultCreateSocket: WebSocketFactory = (url) => new WebSocket(url)

export class LiveConnection {
  private readonly options: LiveConnectionOptions
  private readonly policy: BackoffPolicy
  private readonly createSocket: WebSocketFactory
  private readonly random: () => number
  private readonly network: NetworkMonitor | null
  private readonly maxInternalErrorResumes: number
  private readonly maxProtocolViolations: number

  private currentStatus: ConnectionStatus = { kind: 'idle' }
  private socket: WebSocketLike | null = null
  private generation = 0
  /** `since` of the current socket, and what it must announce first. */
  private socketSince: number | null = null
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  private removeOnlineListener: (() => void) | null = null
  private started = false
  private stopped = false
  /** Retries since the last connection that went live. */
  private attempt = 0
  /** Connect without `since` until a connection goes live (after 4409, or repeated 1011). */
  private forceFresh = false
  private internalErrors: { since: number | null; count: number } = { since: null, count: 0 }
  /** Protocol violations since the last connection that went live. */
  private protocolViolations = 0

  constructor(options: LiveConnectionOptions) {
    this.options = options
    this.policy = { ...DEFAULT_RECONNECT_POLICY, ...options.policy }
    this.createSocket = options.createSocket ?? defaultCreateSocket
    this.random = options.random ?? Math.random
    this.network = options.network === undefined ? browserNetwork() : options.network
    this.maxInternalErrorResumes = options.maxInternalErrorResumes ?? DEFAULT_MAX_INTERNAL_ERROR_RESUMES
    this.maxProtocolViolations = options.maxProtocolViolations ?? DEFAULT_MAX_PROTOCOL_VIOLATIONS
  }

  get status(): ConnectionStatus {
    return this.currentStatus
  }

  /** Opens the first connection. Calling it again has no effect. */
  start(): void {
    if (this.started || this.stopped) return
    this.started = true
    this.removeOnlineListener = this.network?.onOnline(() => this.handleOnline()) ?? null
    this.connect()
  }

  /** Intentional disconnect: closes the socket, cancels any retry, and never reconnects. Idempotent. */
  stop(): void {
    if (this.stopped) return
    this.stopped = true
    this.clearRetryTimer()
    this.removeOnlineListener?.()
    this.removeOnlineListener = null
    this.closeSocket(CLOSE_CODES.NORMAL, 'client disconnect')
    this.setStatus({ kind: 'stopped', reason: 'disconnected', lastClose: null })
  }

  /**
   * Replaces the current socket with a new one at once (with since = resumeFrom()).
   * No effect while a reconnect is already pending (it will resume from the
   * cursor anyway, and skipping its backoff would defeat it) or after a stop.
   */
  restart(): void {
    if (this.stopped || !this.started) return
    if (this.currentStatus.kind === 'reconnecting' || this.currentStatus.kind === 'stopped') return
    this.clearRetryTimer()
    this.closeSocket(CLOSE_CODES.NORMAL, 'client restart')
    this.connect()
  }

  /** After giving up (retries exhausted, or a stop the server asked for): try again from attempt 0. */
  retry(): void {
    if (this.stopped || this.currentStatus.kind !== 'stopped') return
    this.attempt = 0
    this.protocolViolations = 0
    this.connect()
  }

  /**
   * Terminal failure decided by the caller (e.g. a ball that can never be
   * read): closes the socket, cancels any retry, and stops with
   * protocol-error. Only retry() reconnects after this.
   */
  failWithProtocolError(error: ProtocolError): void {
    if (this.stopped || !this.started) return
    this.clearRetryTimer()
    this.closeSocket(CLOSE_CODES.NORMAL, 'protocol error')
    this.setStatus({ kind: 'stopped', reason: 'protocol-error', lastClose: null, protocolError: error })
  }

  private setStatus(status: ConnectionStatus): void {
    this.currentStatus = status
    this.options.onStatus?.(status)
  }

  private connect(): void {
    if (this.stopped) return
    this.clearRetryTimer()
    const since = this.forceFresh ? null : this.options.resumeFrom()
    const generation = ++this.generation
    this.socketSince = since
    this.setStatus({ kind: 'connecting', since })

    let socket: WebSocketLike
    try {
      socket = this.createSocket(liveSocketUrl(this.options.wsBaseUrl, this.options.matchId, since))
    } catch {
      // e.g. an invalid URL: treated like a failed connection.
      this.handleClose(generation, { code: CLOSE_CODES.ABNORMAL, reason: 'could not create the socket', wasClean: false })
      return
    }
    this.socket = socket
    const current = () => generation === this.generation && !this.stopped

    let announced = false
    socket.onopen = () => {
      if (current()) this.setStatus({ kind: 'syncing', since })
    }
    socket.onmessage = (event) => {
      if (!current()) return
      const parsed = parseServerMessage(event.data)
      if (!parsed.ok) {
        if (isProtocolViolation(parsed.error, { fresh: since === null, announced })) this.protocolViolation(parsed.error)
        else this.options.onProtocolError?.(parsed.error, 'forwarded')
        return
      }
      const message = parsed.message
      if (message.matchId !== this.options.matchId) {
        this.protocolViolation({ kind: 'unexpected-message', message: `message for match ${JSON.stringify(message.matchId)} on this match's socket`, messageType: message.type })
        return
      }
      const expected = since === null ? 'ready' : 'resumed'
      if (message.type === 'leaderboard' || message.type === 'chat') {
        // Not part of the delivery stream: forwarded once announced, otherwise
        // ignored (the server sends them only to live subscribers).
        if (announced) this.options.onMessage(message)
        return
      }
      if (message.type === 'ready' || message.type === 'resumed') {
        if (message.type !== expected || announced) {
          this.protocolViolation({ kind: 'unexpected-message', message: `unexpected ${message.type} message`, messageType: message.type })
          return
        }
        announced = true
        this.goLive()
      } else if (since === null && !announced) {
        this.protocolViolation({ kind: 'unexpected-message', message: 'ball before the ready message', messageType: 'ball' })
        return
      }
      this.options.onMessage(message)
    }
    socket.onerror = () => {
      // Always followed by a close event, which decides what happens next.
    }
    socket.onclose = (event) => {
      this.handleClose(generation, { code: event.code, reason: event.reason, wasClean: event.wasClean })
    }
  }

  /** Closes the socket the server broke the protocol on, and reconnects with backoff (bounded). */
  private protocolViolation(error: ProtocolError): void {
    this.options.onProtocolError?.(error, 'connection-reset')
    this.closeSocket(CLOSE_CODES.NORMAL, 'protocol violation')
    this.protocolViolations += 1
    const lastClose: CloseInfo = { code: CLOSE_CODES.NORMAL, reason: `protocol violation: ${error.message}`, wasClean: true }
    if (this.protocolViolations >= this.maxProtocolViolations) {
      this.setStatus({ kind: 'stopped', reason: 'protocol-error', lastClose, protocolError: error })
      return
    }
    this.scheduleReconnect(lastClose)
  }

  private goLive(): void {
    this.protocolViolations = 0
    this.attempt = 0
    this.forceFresh = false
    this.internalErrors = { since: null, count: 0 }
    this.setStatus({ kind: 'live' })
  }

  private handleClose(generation: number, close: CloseInfo): void {
    if (generation !== this.generation || this.stopped) return
    this.detach(this.socket)
    this.socket = null

    switch (closeAction(close.code)) {
      case 'stop-not-found':
        this.setStatus({ kind: 'stopped', reason: 'match-not-found', lastClose: close })
        return
      case 'stop-client-error':
        this.setStatus({ kind: 'stopped', reason: 'client-error', lastClose: close })
        return
      case 'fresh':
        this.forceFresh = true
        break
      case 'resume':
        if (close.code === CLOSE_CODES.INTERNAL_ERROR) {
          const sameSince = this.internalErrors.count > 0 && this.internalErrors.since === this.socketSince
          this.internalErrors = { since: this.socketSince, count: sameSince ? this.internalErrors.count + 1 : 1 }
          if (this.internalErrors.count >= this.maxInternalErrorResumes) {
            this.forceFresh = true
            this.internalErrors = { since: null, count: 0 }
          }
        } else {
          this.internalErrors = { since: null, count: 0 }
        }
        break
    }
    this.scheduleReconnect(close)
  }

  private scheduleReconnect(lastClose: CloseInfo): void {
    if (this.attempt >= this.policy.maxAttempts) {
      this.setStatus({ kind: 'stopped', reason: 'retries-exhausted', lastClose })
      return
    }
    const delayMs = backoffDelay(this.attempt, this.policy, this.random)
    this.attempt += 1
    const waitingForNetwork = this.network !== null && !this.network.isOnline()
    this.setStatus({ kind: 'reconnecting', attempt: this.attempt, delayMs, waitingForNetwork, lastClose })
    // Offline: wait for the `online` event instead of spending attempts.
    if (!waitingForNetwork) this.retryTimer = setTimeout(() => this.connect(), delayMs)
  }

  private handleOnline(): void {
    if (this.stopped || this.currentStatus.kind !== 'reconnecting') return
    this.connect()
  }

  private clearRetryTimer(): void {
    if (this.retryTimer !== null) clearTimeout(this.retryTimer)
    this.retryTimer = null
  }

  private detach(socket: WebSocketLike | null): void {
    if (socket === null) return
    socket.onopen = null
    socket.onmessage = null
    socket.onclose = null
    socket.onerror = null
  }

  private closeSocket(code: number, reason: string): void {
    const socket = this.socket
    if (socket === null) return
    this.socket = null
    this.generation += 1 // anything still in flight from it is stale
    this.detach(socket)
    try {
      socket.close(code, reason)
    } catch {
      // Already closed.
    }
  }
}
