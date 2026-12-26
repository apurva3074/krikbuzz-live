/**
 * Test-only WebSocket protocol helpers: a controllable fake socket, a fake
 * network monitor, and `ready`/`resumed` builders shaped like the backend's
 * (realtime.messages.ts).
 */
import type { NetworkMonitor, WebSocketLike } from '../../features/live-match/live/connection'
import type { ReadyMessage, ResumedMessage } from '../../features/live-match/live/protocol'

export class FakeWebSocket implements WebSocketLike {
  readonly url: string
  onopen: ((event: Event) => void) | null = null
  onmessage: ((event: MessageEvent) => void) | null = null
  onclose: ((event: CloseEvent) => void) | null = null
  onerror: ((event: Event) => void) | null = null
  readonly closeCalls: { code?: number; reason?: string }[] = []

  constructor(url: string) {
    this.url = url
  }

  get params(): URLSearchParams {
    return new URL(this.url).searchParams
  }

  get detached(): boolean {
    return this.onopen === null && this.onmessage === null && this.onclose === null && this.onerror === null
  }

  close(code?: number, reason?: string): void {
    this.closeCalls.push({ code, reason })
  }

  // Server/browser side ------------------------------------------------------

  open(): void {
    this.onopen?.(new Event('open'))
  }

  /** Sends a JSON message (objects are stringified; strings are sent as is). */
  send(message: unknown): void {
    const data = typeof message === 'string' ? message : JSON.stringify(message)
    this.onmessage?.({ data } as MessageEvent)
  }

  sendRaw(data: unknown): void {
    this.onmessage?.({ data } as MessageEvent)
  }

  /** The socket closes (server close, network loss, or refused upgrade as 1006). */
  serverClose(code: number, reason = '', wasClean = code !== 1006): void {
    this.onerror?.(new Event('error'))
    this.onclose?.({ code, reason, wasClean } as CloseEvent)
  }
}

export function socketRecorder() {
  const sockets: FakeWebSocket[] = []
  return {
    sockets,
    createSocket: (url: string) => {
      const socket = new FakeWebSocket(url)
      sockets.push(socket)
      return socket
    },
    latest: () => {
      const socket = sockets.at(-1)
      if (socket === undefined) throw new Error('no socket was created')
      return socket
    },
  }
}

export class FakeNetwork implements NetworkMonitor {
  online = true
  private readonly listeners = new Set<() => void>()

  isOnline(): boolean {
    return this.online
  }

  onOnline(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  get listenerCount(): number {
    return this.listeners.size
  }

  goOffline(): void {
    this.online = false
  }

  goOnline(): void {
    this.online = true
    for (const listener of [...this.listeners]) listener()
  }
}

type ReadyInit = { lastSeq: number; state?: Partial<ReadyMessage['state']>; match?: Partial<ReadyMessage['match']>; config?: Partial<ReadyMessage['config']>; matchId?: string }

export function readyMessage(init: ReadyInit): ReadyMessage {
  return {
    type: 'ready',
    matchId: init.matchId ?? 'demo',
    lastSeq: init.lastSeq,
    match: { name: 'Krikbuzz Live Demo Match', status: 'LIVE', ...init.match },
    state: {
      loopNo: 1,
      innings: 1,
      runs: 0,
      wickets: 0,
      legalBalls: 0,
      strikerId: 'team1-p01',
      nonStrikerId: 'team1-p02',
      currentBowlerId: null,
      previousBowlerId: null,
      dismissedBatterIds: [],
      target: null,
      ...init.state,
    },
    config: { maxLegalBalls: 120, maxWickets: 10, ...init.config },
  }
}

/**
 * The backend's ready after ball 8 of the opening scenario (test/fixtures/innings.ts):
 * 12/0 after one over, p02 keeps strike for over 2, team2-p11 bowled over 1.
 */
export const READY_AFTER_OPENING_OVER: ReadyMessage = readyMessage({
  lastSeq: 8,
  state: { runs: 12, legalBalls: 6, strikerId: 'team1-p02', nonStrikerId: 'team1-p01', previousBowlerId: 'team2-p11' },
})

export function resumedMessage(requestedSince: number, replayedThroughSeq: number, matchId = 'demo'): ResumedMessage {
  return { type: 'resumed', matchId, requestedSince, replayedThroughSeq }
}
