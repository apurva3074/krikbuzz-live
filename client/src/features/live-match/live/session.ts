/**
 * LiveMatchSession: follows one match. It wires a LiveConnection to the
 * live-state reducer and coordinates hydration and gap recovery. It owns no
 * cricket logic: every state change is a liveMatchReducer action.
 *
 * Flow:
 * 1. Fresh connection -> `ready` (snapshot at lastSeq L). The session fetches
 *    the recent history (since = max(0, L - historyWindow)) and, meanwhile,
 *    buffers incoming balls. It then hydrates from the match summary with
 *    the snapshot's score, applies the snapshot (crease, limits, target),
 *    and feeds the newer history balls and the buffer through the reducer
 *    (which drops duplicates and detects gaps), notifying subscribers once.
 *    If the history request fails or times out, it hydrates with an empty
 *    feed at L and reports `history: failed`: the live score keeps working.
 * 2. Every later (re)connection resumes with since = the reducer's cursor;
 *    replayed and live balls go through the reducer, and `resumed` marks a
 *    gap if the replay ended past the cursor.
 * 3. Recovery, one request at a time, always getBallHistory(matchId, { since: cursor })
 *    applied with the reducer's `recover` action:
 *    - gap (the reducer knows balls are missing): repeated until in sync.
 *    - verification (a frame that could not be read may have been a ball):
 *      a response with nothing new confirms the state is complete.
 *    Failures and timeouts back off; after `recoveryPolicy.maxAttempts` in a
 *    row the session reconnects the socket with since = cursor, whose replay
 *    is complete. A gap the socket closes first cancels the request.
 * 4. A `ready` on a later fresh connection (after 4409 or repeated 1011)
 *    at the cursor is applied as a snapshot; at any other seq the session
 *    re-hydrates from it (docs/realtime.md: missed balls are then skipped).
 * 5. Terminal failure (recovery: failed, connection: stopped/protocol-error)
 *    when a ball can never be read, so the cycle cannot end on its own:
 *    the history endpoint returns an unreadable response (a non-retryable
 *    invalid-response) MAX_INVALID_HISTORY_RESPONSES times in a row at the
 *    same cursor, or MAX_INVALID_BALLS_AT_CURSOR invalid balls arrive while
 *    the cursor stays put. Network errors, timeouts and retryable HTTP
 *    errors are never terminal. Only retry() starts again.
 *
 * After dispose() nothing changes any more: callbacks, responses and timers
 * from before are ignored. Switching matches = dispose this session and
 * start a new one; the two share nothing.
 */
import { getBallHistory } from '../../../api/matches.api'
import type { BallEvent } from '../../../api/types/ball'
import type { Match } from '../../../api/types/match'
import { isApiError } from '../../../api/http'
import { appConfig } from '../../../config/env'
import type { LiveMatchAction, LiveMatchState } from '../state/liveMatch.types'
import { initialLiveMatchState, liveMatchReducer } from '../state/liveMatchReducer'
import { summaryFromSnapshot } from '../state/snapshot'
import { backoffDelay, type BackoffPolicy } from './backoff'
import {
  LiveConnection,
  type ConnectionStatus,
  type NetworkMonitor,
  type ProtocolErrorDisposition,
  type WebSocketFactory,
} from './connection'
import type { ChatEvent, CommentaryEvent, LeaderboardMessage, ProtocolError, ReadyMessage, ServerMessage } from './protocol'

export type FetchHistory = (matchId: string, options: { since: number; signal: AbortSignal }) => Promise<BallEvent[]>

/** Deliveries fetched for the feed when hydrating. */
export const DEFAULT_HISTORY_WINDOW = 36
/** Balls held while the hydration history loads; more are dropped (the reducer then sees a gap and recovers). */
export const MAX_BUFFERED_BALLS = 1_000
/** Hydration and recovery requests are aborted after this long. */
export const DEFAULT_REQUEST_TIMEOUT_MS = 15_000
/**
 * Unreadable history responses (non-retryable invalid-response) in a row at
 * the same cursor before failing for good. Validation of the same stored
 * ball fails the same way every time; one repeat rules out a one-off.
 */
export const MAX_INVALID_HISTORY_RESPONSES = 2
/**
 * Invalid balls received while the cursor stays at the same seq before
 * failing for good. Each socket replay re-sends the same ball, so this
 * bounds the replay/recovery cycle even when the history endpoint is down.
 */
export const MAX_INVALID_BALLS_AT_CURSOR = 3

export const DEFAULT_RECOVERY_POLICY: BackoffPolicy = { initialDelayMs: 500, maxDelayMs: 10_000, minDelayMs: 250, maxAttempts: 5 }

export class HistoryTimeoutError extends Error {
  readonly timeoutMs: number

  constructor(timeoutMs: number) {
    super(`the history request did not complete within ${timeoutMs} ms`)
    this.name = 'HistoryTimeoutError'
    this.timeoutMs = timeoutMs
  }
}

export type HistoryStatus = { kind: 'idle' } | { kind: 'loading'; since: number } | { kind: 'loaded' } | { kind: 'failed'; error: unknown }

export type RecoveryMode = 'gap' | 'verify'

export type RecoveryStatus =
  | { kind: 'idle' }
  /** Filling a known gap. */
  | { kind: 'fetching'; since: number }
  /** Checking whether an unreadable frame was a ball after `since`. */
  | { kind: 'verifying'; since: number }
  /** Waiting `delayMs` before the next request; `failures` in a row so far (0 after partial progress). */
  | { kind: 'waiting'; mode: RecoveryMode; delayMs: number; failures: number; lastError: unknown }
  /** Terminal: the missing balls cannot be read. Nothing more is requested until retry(). */
  | { kind: 'failed'; error: unknown }

/** One shared idle value, so setting it again is not a change (and notifies no one). */
const RECOVERY_IDLE: RecoveryStatus = Object.freeze({ kind: 'idle' })

export interface LiveMatchSessionState {
  live: LiveMatchState
  connection: ConnectionStatus
  history: HistoryStatus
  recovery: RecoveryStatus
  lastProtocolError: ProtocolError | null
}

export interface LiveMatchSessionOptions {
  /** The match to follow, from GET /api/matches. */
  match: Match
  wsBaseUrl?: string
  fetchHistory?: FetchHistory
  historyWindow?: number
  /** Timeout of hydration and recovery requests (default 15 s). */
  requestTimeoutMs?: number
  createSocket?: WebSocketFactory
  network?: NetworkMonitor | null
  random?: () => number
  reconnectPolicy?: Partial<BackoffPolicy>
  recoveryPolicy?: Partial<BackoffPolicy>
  maxProtocolViolations?: number
}

interface PendingRequest {
  /** Aborts the request; its result (or timeout) is then never delivered. */
  cancel(): void
}

interface Hydration {
  ready: ReadyMessage
  request: PendingRequest | null
  /** Balls received while the history loads. */
  buffer: BallEvent[]
  /** Seqs of invalid balls received meanwhile. */
  seen: number[]
}

interface Recovery {
  mode: RecoveryMode
  since: number
  request: PendingRequest | null
}

const defaultFetchHistory: FetchHistory = (matchId, { since, signal }) => getBallHistory(matchId, { since, signal })

function isProtocolError(value: unknown): value is ProtocolError {
  return typeof value === 'object' && value !== null && typeof (value as ProtocolError).kind === 'string' && typeof (value as ProtocolError).message === 'string' && !(value instanceof Error)
}

export class LiveMatchSession {
  private readonly match: Match
  private readonly fetchHistory: FetchHistory
  private readonly historyWindow: number
  private readonly requestTimeoutMs: number
  private readonly random: () => number
  private readonly recoveryPolicy: BackoffPolicy
  private readonly connection: LiveConnection
  private readonly listeners = new Set<() => void>()
  private readonly leaderboardListeners = new Set<(message: LeaderboardMessage) => void>()
  private readonly chatListeners = new Set<(event: ChatEvent) => void>()
  private readonly commentaryListeners = new Set<(event: CommentaryEvent) => void>()

  private state: LiveMatchSessionState
  private started = false
  private disposed = false
  private terminal = false

  private hydration: Hydration | null = null
  private recovery: Recovery | null = null
  private recoveryTimer: ReturnType<typeof setTimeout> | null = null
  private recoveryFailures = 0
  /** An unreadable frame arrived: check from the cursor that no ball was lost. */
  private verifyPending = false
  private invalidResponses: { since: number | null; count: number } = { since: null, count: 0 }
  private invalidBalls: { cursor: number | null; count: number } = { cursor: null, count: 0 }

  constructor(options: LiveMatchSessionOptions) {
    this.match = options.match
    this.fetchHistory = options.fetchHistory ?? defaultFetchHistory
    this.historyWindow = options.historyWindow ?? DEFAULT_HISTORY_WINDOW
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS
    this.random = options.random ?? Math.random
    this.recoveryPolicy = { ...DEFAULT_RECOVERY_POLICY, ...options.recoveryPolicy }
    this.connection = new LiveConnection({
      matchId: options.match.id,
      wsBaseUrl: options.wsBaseUrl ?? appConfig.wsBaseUrl,
      resumeFrom: () => this.resumeFrom(),
      onMessage: (message) => this.handleMessage(message),
      onStatus: (connection) => this.update({ connection }),
      onProtocolError: (error, disposition) => this.handleProtocolError(error, disposition),
      createSocket: options.createSocket,
      network: options.network,
      random: options.random,
      policy: options.reconnectPolicy,
      maxProtocolViolations: options.maxProtocolViolations,
    })
    this.state = {
      live: initialLiveMatchState,
      connection: this.connection.status,
      history: { kind: 'idle' },
      recovery: RECOVERY_IDLE,
      lastProtocolError: null,
    }
  }

  get matchId(): string {
    return this.match.id
  }

  getState(): LiveMatchSessionState {
    return this.state
  }

  /** Called after every state change (until dispose). */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /**
   * Called for every `leaderboard` message (until dispose). Leaderboards are
   * not match state: they never pass through the reducer, change the cursor
   * or notify state subscribers.
   */
  subscribeLeaderboard(listener: (message: LeaderboardMessage) => void): () => void {
    this.leaderboardListeners.add(listener)
    return () => this.leaderboardListeners.delete(listener)
  }

  /** Called for every `chat` message (until dispose); like leaderboards, never match state. */
  subscribeChat(listener: (event: ChatEvent) => void): () => void {
    this.chatListeners.add(listener)
    return () => this.chatListeners.delete(listener)
  }

  /** Called for every `commentary` message (until dispose); like chat, never match state. */
  subscribeCommentary(listener: (event: CommentaryEvent) => void): () => void {
    this.commentaryListeners.add(listener)
    return () => this.commentaryListeners.delete(listener)
  }

  /**
   * Connects on the next microtask, so a start immediately followed by
   * dispose (React StrictMode's effect re-run) opens no socket at all.
   */
  start(): void {
    if (this.started || this.disposed) return
    this.started = true
    queueMicrotask(() => {
      if (!this.disposed) this.connection.start()
    })
  }

  /** Reconnect after the connection gave up (retries exhausted, a stop the server asked for, or a terminal failure). */
  retry(): void {
    if (this.disposed) return
    if (this.terminal) {
      this.terminal = false
      this.invalidResponses = { since: null, count: 0 }
      this.invalidBalls = { cursor: null, count: 0 }
      this.update({ recovery: RECOVERY_IDLE })
    }
    this.connection.retry()
  }

  /** Stops everything for good: socket, timers, in-flight requests, listeners. Idempotent. */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.connection.stop()
    this.hydration?.request?.cancel()
    this.hydration = null
    this.cancelRecoveryWork()
    this.listeners.clear()
    this.leaderboardListeners.clear()
    this.chatListeners.clear()
    this.commentaryListeners.clear()
  }

  // -------------------------------------------------------------------------

  private update(patch: Partial<LiveMatchSessionState>): void {
    if (this.disposed) return
    const next = { ...this.state, ...patch }
    if ((Object.keys(patch) as (keyof LiveMatchSessionState)[]).every((key) => next[key] === this.state[key])) return
    this.state = next
    for (const listener of [...this.listeners]) listener()
  }

  private dispatch(action: LiveMatchAction): void {
    this.update({ live: liveMatchReducer(this.state.live, action) })
  }

  private cursor(): number | null {
    return this.state.live.phase === 'live' ? this.state.live.live.cursor : null
  }

  private inGap(): boolean {
    return this.state.live.phase === 'live' && this.state.live.live.sync.kind === 'gap'
  }

  /** Resume from the cursor, unless the state is still waiting for a snapshot. */
  private resumeFrom(): number | null {
    if (this.hydration !== null) return null
    return this.cursor()
  }

  /**
   * A history request with a timeout. Exactly one of onResult/onError runs,
   * at most once, and never after cancel(), the timeout, or dispose().
   */
  private requestHistory(since: number, onResult: (balls: BallEvent[]) => void, onError: (error: unknown) => void): PendingRequest {
    const controller = new AbortController()
    let settled = false
    let timer: ReturnType<typeof setTimeout> | null = null
    const settle = (): boolean => {
      if (settled) return false
      settled = true
      if (timer !== null) clearTimeout(timer)
      return true
    }
    timer = setTimeout(() => {
      if (!settle()) return
      controller.abort()
      if (!this.disposed) onError(new HistoryTimeoutError(this.requestTimeoutMs))
    }, this.requestTimeoutMs)
    this.fetchHistory(this.match.id, { since, signal: controller.signal }).then(
      (balls) => {
        if (settle() && !this.disposed) onResult(balls)
      },
      (error: unknown) => {
        if (settle() && !this.disposed) onError(error)
      },
    )
    return {
      cancel: () => {
        if (settle()) controller.abort()
      },
    }
  }

  private handleMessage(message: ServerMessage): void {
    if (this.disposed || this.terminal) return
    switch (message.type) {
      case 'leaderboard':
        for (const listener of [...this.leaderboardListeners]) listener(message)
        return
      case 'chat':
        for (const listener of [...this.chatListeners]) listener(message)
        return
      case 'commentary':
        for (const listener of [...this.commentaryListeners]) listener(message)
        return
      case 'ready':
        this.handleReady(message)
        return
      case 'resumed':
        this.dispatch({ type: 'resumed', resumed: message })
        break
      case 'ball':
        if (this.hydration !== null) {
          if (this.hydration.buffer.length < MAX_BUFFERED_BALLS) this.hydration.buffer.push(message)
          return
        }
        this.dispatch({ type: 'ball', event: message })
        break
    }
    this.maybeRecover()
  }

  /**
   * Protocol errors the connection forwarded (its socket stays open):
   * - unknown type: ignored (the server may add message types);
   * - invalid ball with a readable seq: that ball is missing (a gap, recovered at once);
   * - malformed JSON, binary frame, any other unreadable message: it may have
   *   been a ball, so the state is verified from the cursor.
   * Violations the connection handles itself (connection-reset) are only recorded.
   */
  private handleProtocolError(error: ProtocolError, disposition: ProtocolErrorDisposition): void {
    this.update({ lastProtocolError: error })
    if (disposition !== 'forwarded' || this.disposed || this.terminal || error.kind === 'unknown-type') return
    if (error.kind === 'invalid-message' && error.messageType === 'ball') {
      const cursor = this.cursor()
      const count = this.invalidBalls.cursor === cursor ? this.invalidBalls.count + 1 : 1
      this.invalidBalls = { cursor, count }
      if (count >= MAX_INVALID_BALLS_AT_CURSOR) {
        this.fail(error)
        return
      }
      if (error.seq !== undefined) {
        if (this.hydration !== null) this.hydration.seen.push(error.seq)
        else this.dispatch({ type: 'seen', seq: error.seq })
        this.maybeRecover()
        return
      }
    }
    this.verifyPending = true
    this.maybeRecover()
  }

  private handleReady(ready: ReadyMessage): void {
    // A new snapshot supersedes any hydration or recovery in progress (and
    // what an earlier socket buffered for it).
    this.hydration?.request?.cancel()
    this.hydration = null
    this.cancelRecoveryWork()
    this.update({ recovery: RECOVERY_IDLE })

    if (this.cursor() === ready.lastSeq) {
      this.dispatch({ type: 'snapshot', ready })
      this.maybeRecover()
      return
    }

    const hydration: Hydration = { ready, request: null, buffer: [], seen: [] }
    this.hydration = hydration
    const since = Math.max(0, ready.lastSeq - this.historyWindow)
    this.update({ history: { kind: 'loading', since } })
    hydration.request = this.requestHistory(
      since,
      (balls) => {
        if (this.hydration === hydration) this.finishHydration(hydration, { since, balls })
      },
      (error) => {
        if (this.hydration === hydration) this.finishHydration(hydration, null, error)
      },
    )
  }

  /**
   * Builds the hydrated state in one go and notifies subscribers once, so
   * no intermediate (e.g. hydration-failed) state is ever observable.
   *
   * When the history is unavailable the feed starts empty at the snapshot,
   * also on a re-hydration: the previous feed is not kept, because it is not
   * contiguous with the snapshot (a ready behind the cursor means the history
   * was reset; one ahead of it leaves balls in between that were never seen).
   */
  private finishHydration(hydration: Hydration, history: { since: number; balls: readonly BallEvent[] } | null, error?: unknown): void {
    this.hydration = null
    const { ready } = hydration
    const summary = summaryFromSnapshot(this.match, ready)
    const known = history?.balls.filter((ball) => ball.seq <= ready.lastSeq) ?? []
    const newer = history?.balls.filter((ball) => ball.seq > ready.lastSeq) ?? []
    const emptyFeed = { since: ready.lastSeq, balls: [] }

    let live = liveMatchReducer(this.state.live, { type: 'hydrate', match: summary, history: history === null ? emptyFeed : { since: history.since, balls: known } })
    let historyStatus: HistoryStatus = history === null ? { kind: 'failed', error } : { kind: 'loaded' }
    if (live.phase !== 'live') {
      // Not expected (the history was validated for this match and since); keep the live score anyway.
      historyStatus = { kind: 'failed', error: live.phase === 'hydration-failed' ? live.error : error }
      live = liveMatchReducer(live, { type: 'hydrate', match: summary, history: emptyFeed })
    }
    live = liveMatchReducer(live, { type: 'snapshot', ready })
    for (const ball of [...newer, ...hydration.buffer]) live = liveMatchReducer(live, { type: 'ball', event: ball })
    for (const seq of hydration.seen) live = liveMatchReducer(live, { type: 'seen', seq })

    this.update({ live, history: historyStatus })
    this.maybeRecover()
  }

  private maybeRecover(): void {
    if (this.disposed || this.terminal || this.hydration !== null) return
    if (this.recovery !== null) {
      // The socket (replay or live balls) closed the gap first: the request is no longer needed.
      if (this.recovery.mode === 'gap' && !this.inGap()) {
        this.cancelRecoveryWork()
        this.update({ recovery: RECOVERY_IDLE })
      }
      return
    }
    if (this.recoveryTimer !== null) {
      if (!this.inGap() && !this.verifyPending) {
        this.cancelRecoveryWork()
        this.update({ recovery: RECOVERY_IDLE })
      }
      return
    }
    if (this.inGap()) {
      this.startRecovery('gap')
    } else if (this.verifyPending && this.cursor() !== null) {
      this.startRecovery('verify')
    } else {
      this.recoveryFailures = 0
      this.update({ recovery: RECOVERY_IDLE })
    }
  }

  private startRecovery(mode: RecoveryMode): void {
    const since = this.cursor()
    if (since === null) return
    if (mode === 'verify') this.verifyPending = false
    const recovery: Recovery = { mode, since, request: null }
    this.recovery = recovery
    this.update({ recovery: mode === 'verify' ? { kind: 'verifying', since } : { kind: 'fetching', since } })

    recovery.request = this.requestHistory(
      since,
      (balls) => {
        if (this.recovery !== recovery) return
        this.recovery = null
        this.invalidResponses = { since: null, count: 0 }
        this.dispatch({ type: 'recover', history: { since, balls } })
        if (!this.inGap()) {
          // In sync; for a verification, a response with nothing new confirms it.
          this.recoveryFailures = 0
          this.maybeRecover()
        } else if ((this.cursor() ?? since) > since) {
          // Partial: balls arrived after the request was served. Ask again.
          this.recoveryFailures = 0
          this.startRecovery('gap')
        } else {
          this.recoveryFailed(new Error(`recovery from ${since} returned no missing balls`), mode, since)
        }
      },
      (error) => {
        if (this.recovery !== recovery) return
        this.recovery = null
        this.recoveryFailed(error, mode, since)
      },
    )
  }

  private recoveryFailed(error: unknown, mode: RecoveryMode, since: number): void {
    if (mode === 'verify' && !this.inGap()) this.verifyPending = true // still unverified

    if (isApiError(error) && error.kind === 'invalid-response' && !error.retryable) {
      const count = this.invalidResponses.since === since ? this.invalidResponses.count + 1 : 1
      this.invalidResponses = { since, count }
      if (count >= MAX_INVALID_HISTORY_RESPONSES) {
        this.fail(error)
        return
      }
    }

    this.recoveryFailures += 1
    if (this.recoveryFailures >= this.recoveryPolicy.maxAttempts) {
      // The socket's own replay (since = cursor) is complete: let it fill the gap
      // (and settle a verification). A reconnect already pending does the same.
      this.recoveryFailures = 0
      this.verifyPending = false
      this.update({ recovery: RECOVERY_IDLE })
      this.connection.restart()
      return
    }
    const retryAfter = isApiError(error) ? (error.retryAfterMs ?? 0) : 0
    const delayMs = backoffDelay(this.recoveryFailures - 1, this.recoveryPolicy, this.random, retryAfter)
    this.update({ recovery: { kind: 'waiting', mode, delayMs, failures: this.recoveryFailures, lastError: error } })
    this.recoveryTimer = setTimeout(() => {
      this.recoveryTimer = null
      this.maybeRecover()
    }, delayMs)
  }

  /** Terminal failure: no more sockets or requests until retry(). */
  private fail(error: unknown): void {
    if (this.terminal || this.disposed) return
    this.terminal = true
    this.hydration?.request?.cancel()
    this.hydration = null
    this.cancelRecoveryWork()
    this.verifyPending = false
    this.update({ recovery: { kind: 'failed', error } })
    const protocolError: ProtocolError = isProtocolError(error)
      ? error
      : { kind: 'invalid-message', messageType: 'ball', message: `the match history contains a ball this client cannot read: ${error instanceof Error ? error.message : String(error)}` }
    this.connection.failWithProtocolError(protocolError)
  }

  private cancelRecoveryWork(): void {
    this.recovery?.request?.cancel()
    this.recovery = null
    if (this.recoveryTimer !== null) clearTimeout(this.recoveryTimer)
    this.recoveryTimer = null
    this.recoveryFailures = 0
  }
}
