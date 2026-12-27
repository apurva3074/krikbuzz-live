/**
 * Per-instance match feeds: fetch persisted deliveries once per match and
 * hand ordered, de-duplicated events to many subscribers.
 *
 * PostgreSQL is the source of truth. A notification is only a hint that a
 * match may have new balls; the feed always reads them with
 * loadDeliveriesAfter(), never trusting the notification's seq.
 *
 * MatchFeed (one per match per instance, created by the first subscriber,
 * closed when the last one leaves):
 * - `lastFetchedSeq`: the last seq fetched and offered to subscribers.
 * - One fetch at a time; requests during a fetch coalesce into one more
 *   pass. Pages of `pageSize` (<= 500) are read in ascending seq until a
 *   short page; every seq must be lastFetchedSeq + 1 (a gap fails the fetch,
 *   which is retried with bounded backoff, never delivered out of order).
 * - Failed fetches: database errors are retried indefinitely (capped
 *   backoff); a gap for at most maxSyncAttempts consecutive fetches; any
 *   other error (malformed row, serialization, bug) is fatal. A fatal or
 *   exhausted failure ends every subscriber with "unavailable" (the gateway
 *   closes with 1011) and closes the feed; the next subscriber starts afresh.
 * - Each ball is serialized once and offered to every subscriber without
 *   waiting for any of them.
 * - Player names: before a page (live fetch or replay page) is serialized,
 *   `players.ensure(page)` loads the names of its players in at most one
 *   query (cached), so live and replayed balls carry the same name fields.
 *
 * Subscriber (one per connection; see realtime.messages.ts for the protocol):
 * - Fresh (since = null): buffer live events -> load a consistent snapshot ->
 *   send `ready` (cursor = snapshot.lastSeq) -> sync -> live.
 * - Reconnect (since = S): buffer live events -> capture H =
 *   snapshot.lastSeq -> replay (S, H] from PostgreSQL -> send
 *   `resumed(S, H)` -> sync -> live. Every reconnect replays in full,
 *   however far behind: in pages of `pageSize`, each page read under a read
 *   permit, and sent through the bounded queue (the client's own pace sets
 *   the speed), so memory stays bounded by one page plus the queue and the
 *   live buffer (which, on overflow, is discarded and refilled from
 *   PostgreSQL).
 * - Sync: drain the buffer in seq order, dropping seq <= cursor; a gap, or a
 *   buffer that overflowed and was discarded, is filled from PostgreSQL
 *   before continuing. Only when the buffer is empty does the subscriber go
 *   live (synchronously, so no event can slip between the check and the
 *   switch).
 * - Live: seq <= cursor is dropped as a duplicate; cursor + 1 is queued; a
 *   gap, or a full send queue, switches back to sync (recovery from the
 *   database, so nothing is lost).
 * - Subscribers' database reads (the snapshot and each replay page) share
 *   one admission budget per instance, ReadAdmission: at most
 *   maxConcurrentReads at once, FIFO, with at most maxReadWaiters waiting
 *   (more are closed as "replay_busy", 1013). A permit covers one read
 *   attempt and its serialization, never a retry backoff or the wait for a
 *   slow client, so neither can hold a permit. The feed's own fetch and
 *   recovery reads need none (one fetch per match; recovery is bounded by
 *   maxRecoveryBacklog).
 * - Recovery never serves a backlog larger than maxRecoveryBacklog: a live
 *   subscriber that falls further behind the feed is closed as a slow
 *   consumer, so a slow reader cannot turn recovery (whose reads hold no
 *   permit) into an unlimited replay outside the admission budget. Its
 *   reconnect then replays under read admission like any other.
 * - Messages go to the sink one at a time through a bounded queue. A send
 *   that does not complete within `sendTimeoutMs` closes the subscriber as a
 *   slow consumer; others are never affected.
 */
import { fullJitter, type RetryRandom } from "../../lib/jitter.js";
import type { Delivery } from "../scoring/scoring.types.js";
import { SimulatorRepositoryError } from "../simulator/simulator.errors.js";
import { INT4_MAX } from "../simulator/simulator.innings.js";
import type { PredictionRepository } from "../predictions/predictions.repository.js";
import type { SimulatorRepository } from "../simulator/simulator.repository.js";
import { NO_PLAYER_DIRECTORY, type PlayerDirectory } from "../teams/players.directory.js";
import type { BallNotification, ConnectedEvent } from "./realtime.listener.js";
import type { ChatMessageView } from "../chat/chat.repository.js";
import type { CommentaryView } from "../commentary/commentary.repository.js";
import { type PlayerNames, toBallEvent, toChatEvent, toCommentaryEvent, toLeaderboardMessage, toReadyMessage, toResumedMessage } from "./realtime.messages.js";

export type FeedStore = Pick<SimulatorRepository, "loadDeliveriesAfter" | "loadMatchSnapshot">;

/** Where leaderboards are read after a settlement (the main pool's prediction repository). */
export type LeaderboardStore = Pick<PredictionRepository, "loadLeaderboard">;

/** Why the feed ended a subscription (the gateway maps these to close codes). */
export type SubscriberCloseReason =
  /** The match has no state. */
  | "match_not_found"
  /** `since` is ahead of the persisted history. */
  | "invalid_cursor"
  /** A send did not complete within sendTimeoutMs. */
  | "slow_consumer"
  /** The sink's send threw or rejected. */
  | "send_failed"
  /** PostgreSQL could not provide the data after bounded retries. */
  | "unavailable"
  /** Too many database reads (snapshots, replay pages) are waiting on this instance; try again later. */
  | "replay_busy"
  /** The database connection pool had no free connection; try again later (not retried here). */
  | "overloaded"
  /** The feed manager is stopping. */
  | "shutdown";

/** What the gateway provides per connection. No transport types leak in. */
export interface SubscriberSink {
  /** Sends one serialized message; resolve once the transport accepted it. */
  send(data: string): void | Promise<void>;
  /** The feed ended this subscription; the gateway closes the connection. */
  close(reason: SubscriberCloseReason): void;
}

export type SubscriberState = "starting" | "syncing" | "live" | "closed";

export interface Subscription {
  readonly state: SubscriberState;
  /** The client's cursor once every queued message is sent (null before ready/replay). */
  readonly lastQueuedSeq: number | null;
  /** The cursor the client has actually been sent. */
  readonly lastSentSeq: number | null;
  /** Ends the subscription without calling sink.close. Idempotent. */
  unsubscribe(): void;
  /** Resolves with why the subscription ended. */
  readonly closed: Promise<SubscriberCloseReason | "unsubscribed">;
}

export interface FeedLimits {
  /** Deliveries per database page (1..500). */
  pageSize: number;
  /** Live events buffered while starting or syncing; beyond it the buffer is discarded and refilled from PostgreSQL. */
  maxBufferedEvents: number;
  /** Messages queued per subscriber; a full queue triggers recovery from PostgreSQL. */
  maxQueuedMessages: number;
  /** Longest a single sink.send may take before the subscriber is a slow consumer. */
  sendTimeoutMs: number;
  /** First retry delay after a database failure; doubles per consecutive failure. */
  retryBaseDelayMs: number;
  /** Upper bound for retry delays. */
  retryMaxDelayMs: number;
  /** Database attempts per subscriber operation before closing it as unavailable. */
  maxSyncAttempts: number;
  /**
   * Most balls a live subscriber may fall behind the feed and still be caught
   * up by recovery (reads without a permit); further behind it is closed as
   * a slow consumer. Never applies to a reconnect's own replay, which is
   * always complete.
   */
  maxRecoveryBacklog: number;
  /** Subscriber database reads (snapshot or replay page, with its serialization) running at once per instance. */
  maxConcurrentReads: number;
  /** Subscriber database reads waiting for a permit, FIFO; a read arriving beyond it closes its subscriber as "replay_busy". */
  maxReadWaiters: number;
}

export const MAX_FEED_PAGE_SIZE = 500;

export const DEFAULT_FEED_LIMITS: Readonly<FeedLimits> = Object.freeze({
  pageSize: MAX_FEED_PAGE_SIZE,
  maxBufferedEvents: 1_000,
  maxQueuedMessages: 256,
  sendTimeoutMs: 30_000,
  retryBaseDelayMs: 500,
  retryMaxDelayMs: 10_000,
  maxSyncAttempts: 5,
  maxRecoveryBacklog: 1_000,
  maxConcurrentReads: 8,
  maxReadWaiters: 64,
});

export interface FeedStats {
  matchId: string;
  lastFetchedSeq: number | null;
  subscribers: number;
  fetching: boolean;
}

export interface ReadStats {
  /** Subscriber database reads holding a permit. */
  active: number;
  /** Subscriber database reads waiting for a permit. */
  waiting: number;
}

export interface FeedManager {
  /** Starts a subscription: since = null for a fresh connection, S for a reconnect. */
  subscribe(params: { matchId: string; since: number | null; sink: SubscriberSink }): Subscription;
  /** Listener callback: a match may have new deliveries. Never waits for subscribers. */
  onNotification(notification: BallNotification): void;
  /**
   * Listener callback: ball `seq` settled predictions. Reads the match's
   * leaderboard (one read at a time per match, coalesced) and sends it to the
   * feed's LIVE subscribers. Returns at once: never awaited by the listener,
   * so it cannot delay ball delivery, and a failed read is only logged (the
   * ball was committed before the notification existed; nothing is rolled
   * back or retried).
   */
  onLeaderboardNotification(notification: BallNotification): void;
  /**
   * Listener callback: a committed chat message. Serialized once and offered
   * to the match feed's LIVE subscribers, synchronously, with no database
   * read; it never touches the ball cursor. Subscribers that are not live,
   * or whose queue is full, do not get it: clients detect the gap in
   * `message.seq` and recover it over REST.
   */
  onChatNotification(message: ChatMessageView): void;
  /**
   * Listener callback: a stored AI commentary line. Like chat: serialized
   * once, offered to the match feed's LIVE subscribers without a database
   * read, never moving the ball cursor. Missed lines are recovered from the
   * ball history (GET /api/matches/:id/balls).
   */
  onCommentaryNotification(line: CommentaryView): void;
  /** Listener callback after (re)connecting: every active feed re-reads from PostgreSQL. */
  onListenerConnected(event: ConnectedEvent): void;
  stats(): FeedStats[];
  readStats(): ReadStats;
  /** True while a new database read would be turned away (every permit taken, waiting queue full). */
  isSaturated(): boolean;
  /** Ends every subscription ("shutdown") and stops all work. Idempotent. */
  stop(): Promise<void>;
}

export interface FeedManagerOptions {
  store: FeedStore;
  limits?: Partial<FeedLimits>;
  log?: (message: string) => void;
  /** Error-level log; defaults to `log` when that is given, else console.error. */
  logError?: (message: string) => void;
  /** Full jitter for retry delays (e.g. Math.random); without it delays are exactly the backoff cap. */
  retryRandom?: RetryRandom;
  /** Player names for ball events (default: none, every name field null). */
  players?: PlayerDirectory;
  /**
   * Leaderboards to publish after a leaderboard notification. Without it,
   * leaderboard notifications are ignored (clients still read it over REST).
   */
  leaderboard?: LeaderboardStore;
}

/** One serialized ball, shared by every subscriber of a feed. */
interface FeedEvent {
  seq: number;
  data: string;
}

/** A queued message and the client's cursor once it is sent. */
interface Outbound {
  data: string;
  cursorAfter: number;
}

class SequenceGapError extends Error {
  constructor(expected: number, actual: number) {
    super(`expected seq ${expected}, got ${actual}`);
    this.name = "SequenceGapError";
  }
}

class SubscriberClosed extends Error {
  constructor() {
    super("subscriber closed");
    this.name = "SubscriberClosed";
  }
}

function describe(error: unknown): string {
  if (error instanceof SimulatorRepositoryError) return `${error.name} ${error.code}`;
  if (error instanceof Error) return `${error.name}: ${error.message}`;
  return "unknown error";
}

/** Only transient database errors are worth retrying. */
function isRetryable(error: unknown): boolean {
  return error instanceof SimulatorRepositoryError && error.code === "DATABASE_ERROR";
}

/** The connection pool had no free connection: shed, never retried by a subscriber. */
function isPoolExhausted(error: unknown): boolean {
  return error instanceof SimulatorRepositoryError && error.code === "POOL_EXHAUSTED";
}

/**
 * How a failed feed fetch is handled:
 * - "transient": a database error or an exhausted pool; retried with capped,
 *   jittered backoff, unbounded (closing subscribers would not help while
 *   PostgreSQL is unreachable, and the one fetch per match serves them all);
 * - "gap": a sequence gap; retried for at most maxSyncAttempts consecutive
 *   fetches (commits are serialized, so a lasting gap is an integrity fault);
 * - "fatal": anything else (malformed rows, serialization or query errors,
 *   bugs); retrying cannot help, so the feed ends its subscribers.
 */
type FetchFailure = "transient" | "gap" | "fatal";

function classifyFetchFailure(error: unknown): FetchFailure {
  if (isRetryable(error) || isPoolExhausted(error)) return "transient";
  if (error instanceof SequenceGapError) return "gap";
  return "fatal";
}

function serialize(delivery: Delivery, names: PlayerNames): FeedEvent {
  return { seq: delivery.seq, data: JSON.stringify(toBallEvent(delivery, names)) };
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
  });
}

/**
 * FIFO admission for subscribers' database reads: at most `max` hold a
 * permit, at most `maxWaiters` wait. A released permit passes straight to
 * the oldest waiter. A waiter whose subscriber closes is removed at once (its
 * promise rejects with SubscriberClosed), so it never takes a permit. Every
 * release function works once, so a permit is returned exactly once on every
 * exit path.
 */
class ReadAdmission {
  private active = 0;
  private readonly waiters: { grant: (release: () => void) => void }[] = [];

  constructor(
    private readonly max: number,
    private readonly maxWaiters: number,
  ) {}

  stats(): ReadStats {
    return { active: this.active, waiting: this.waiters.length };
  }

  /** True when acquire() would return null. */
  get saturated(): boolean {
    return this.active >= this.max && this.waiters.length >= this.maxWaiters;
  }

  /** Resolves with the permit's release function; null when the waiting queue is full. */
  acquire(signal: AbortSignal): Promise<() => void> | null {
    if (signal.aborted) return Promise.reject(new SubscriberClosed());
    if (this.active < this.max) {
      this.active += 1;
      return Promise.resolve(this.releaser());
    }
    if (this.waiters.length >= this.maxWaiters) return null;
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        const index = this.waiters.indexOf(waiter);
        if (index !== -1) this.waiters.splice(index, 1);
        reject(new SubscriberClosed());
      };
      const waiter = {
        grant: (release: () => void) => {
          signal.removeEventListener("abort", onAbort);
          resolve(release);
        },
      };
      signal.addEventListener("abort", onAbort, { once: true });
      this.waiters.push(waiter);
    });
  }

  private releaser(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = this.waiters.shift();
      if (next) next.grant(this.releaser()); // the permit stays taken, by the next waiter
      else this.active -= 1;
    };
  }
}

const backoff = (limits: FeedLimits, failures: number) =>
  Math.min(limits.retryMaxDelayMs, limits.retryBaseDelayMs * 2 ** Math.max(0, failures - 1));

class Subscriber implements Subscription {
  state: SubscriberState = "starting";
  /** Last seq queued (the client's cursor once the queue drains). */
  private cursor: number | null = null;
  private sent: number | null = null;
  private buffer: FeedEvent[] = [];
  private overflowed = false;
  private readonly queue: Outbound[] = [];
  private pumping = false;
  /** True from startSync() until the sync loop has exited (cleared by the loop itself). */
  private syncRunning = false;
  private roomWaiters: (() => void)[] = [];
  private readonly abort = new AbortController();
  private resolveClosed!: (reason: SubscriberCloseReason | "unsubscribed") => void;
  readonly closed = new Promise<SubscriberCloseReason | "unsubscribed">((resolve) => {
    this.resolveClosed = resolve;
  });

  constructor(
    private readonly feed: MatchFeed,
    private readonly since: number | null,
    private readonly sink: SubscriberSink,
    private readonly limits: FeedLimits,
    private readonly store: FeedStore,
    private readonly log: (message: string) => void,
    private readonly admission: ReadAdmission,
    private readonly retryRandom: RetryRandom | undefined,
    private readonly players: PlayerDirectory,
  ) {}

  get lastQueuedSeq(): number | null {
    return this.cursor;
  }

  get lastSentSeq(): number | null {
    return this.sent;
  }

  get isLive(): boolean {
    return this.state === "live";
  }

  /** The cursor once live (non-null). */
  get liveCursor(): number {
    return this.cursor ?? 0;
  }

  unsubscribe(): void {
    this.end("unsubscribed");
  }

  /** Called by the feed for every fetched ball; never blocks. */
  offer(event: FeedEvent): void {
    if (this.state === "closed") return;
    if (this.state === "live") {
      const cursor = this.cursor!;
      if (event.seq <= cursor) return; // duplicate
      if (event.seq === cursor + 1 && this.queue.length < this.limits.maxQueuedMessages) {
        this.push({ data: event.data, cursorAfter: event.seq });
        this.cursor = event.seq;
        return;
      }
      // A gap or a full queue: recover from PostgreSQL instead of dropping or reordering.
      this.state = "syncing";
      if (event.seq === cursor + 1) this.overflowed = true;
      else this.buffer.push(event);
      this.startSync();
      return;
    }
    // starting / syncing: buffer (bounded; on overflow, refill from PostgreSQL later).
    if (this.overflowed) return;
    if (this.buffer.length >= this.limits.maxBufferedEvents) {
      this.overflowed = true;
      this.buffer = [];
      return;
    }
    this.buffer.push(event);
  }

  /**
   * A non-ball message (a leaderboard) for a LIVE subscriber, queued after
   * every ball already queued; it does not move the cursor. Dropped while
   * starting or syncing (the protocol sends nothing but balls before the
   * subscriber is live) and when the queue is full: it never delays or
   * displaces a ball, and the client re-reads it over REST on (re)connect.
   */
  offerSide(data: string): void {
    if (this.state !== "live" || this.queue.length >= this.limits.maxQueuedMessages) return;
    this.push({ data, cursorAfter: this.cursor! });
  }

  /** Runs the fresh-connection or reconnect start, then syncs to live. */
  async start(matchId: string): Promise<void> {
    try {
      const snapshot = await this.withRetries("load the snapshot", () => this.admitted(() => this.store.loadMatchSnapshot(matchId)));
      this.ensureOpen();
      if (snapshot === null) return this.end("match_not_found");

      const boundary = snapshot.lastSeq; // H
      if (this.since !== null && this.since > boundary) return this.end("invalid_cursor");
      if (this.since === null) {
        // A fresh connection: the snapshot at H replaces the balls before it (none of them is read).
        await this.waitForRoom();
        this.push({ data: JSON.stringify(toReadyMessage(snapshot)), cursorAfter: boundary });
        this.cursor = boundary;
      } else {
        // A reconnect: replay every ball in (S, H], however many.
        this.cursor = this.since;
        await this.fillFromDatabase(matchId, boundary);
        await this.waitForRoom();
        this.push({ data: JSON.stringify(toResumedMessage(matchId, this.since, boundary)), cursorAfter: boundary });
      }
      this.state = "syncing";
      this.startSync();
    } catch (error) {
      this.fail(error);
    }
  }

  /**
   * Starts the sync loop unless it is running. `syncRunning` is cleared by
   * the loop in the same turn as its last `state` check, so a switch back to
   * "syncing" is either seen by the running loop or starts a new one: never
   * lost, and two loops never overlap.
   */
  private startSync(): void {
    if (this.syncRunning) return;
    this.syncRunning = true;
    void this.sync();
  }

  /**
   * Drains the buffer in order, filling gaps from PostgreSQL, then goes live.
   * The loop, its error handling and the flag reset are in this one function:
   * an `await` between the loop exit and the reset would reopen the window.
   */
  private async sync(): Promise<void> {
    try {
      while (this.state === "syncing") {
        if (this.overflowed) {
          this.overflowed = false;
          this.buffer = [];
          await this.fillFromDatabase(this.feed.matchId, null);
          continue;
        }
        let gap = false;
        while (this.buffer.length > 0) {
          const event = this.buffer[0]!;
          if (event.seq <= this.cursor!) {
            this.buffer.shift();
            continue;
          }
          if (event.seq !== this.cursor! + 1) {
            gap = true;
            break;
          }
          await this.waitForRoom();
          // The buffer may have been discarded (overflow) while waiting.
          if (this.buffer[0] !== event) break;
          this.buffer.shift();
          this.push({ data: event.data, cursorAfter: event.seq });
          this.cursor = event.seq;
        }
        if (this.overflowed) continue;
        if (gap) {
          await this.fillFromDatabase(this.feed.matchId, null);
          continue;
        }
        if (this.buffer.length > 0) continue;
        // The feed already offered balls past this cursor (before this
        // subscriber was registered): fetch them rather than wait for a gap.
        const fed = this.feed.lastFetchedSeq;
        if (fed !== null && fed > this.cursor!) {
          await this.fillFromDatabase(this.feed.matchId, null);
          continue;
        }
        // Nothing buffered and no await since the last check: switch atomically.
        this.state = "live";
        this.feed.subscriberIsLive(this);
      }
    } catch (error) {
      this.fail(error); // before the flag clears: a failed subscriber is closed first
    } finally {
      this.syncRunning = false;
    }
  }

  /**
   * Sends persisted balls after the cursor: up to `boundary` (replay), or
   * until PostgreSQL has nothing newer (boundary = null). Every seq must be
   * cursor + 1. Each page is read, checked and serialized before any of it is
   * sent; for a replay, each attempt at that work holds a read permit,
   * released before any retry backoff and before waiting for the client.
   */
  private async fillFromDatabase(matchId: string, boundary: number | null): Promise<void> {
    for (;;) {
      this.ensureOpen();
      if (boundary !== null && this.cursor! >= boundary) return;
      if (boundary === null) this.ensureBacklogWithinLimit();
      const after = this.cursor!;
      const loadPage = async (): Promise<{ events: FeedEvent[]; pageLength: number }> => {
        const page = await this.store.loadDeliveriesAfter(matchId, after, this.limits.pageSize);
        this.ensureOpen();
        await this.players.ensure(page);
        this.ensureOpen();
        if (page.length === 0 && boundary !== null) {
          throw new Error(`replay found no ball after seq ${after}, but the snapshot is at seq ${boundary}`);
        }
        const events: FeedEvent[] = [];
        let expected = after + 1;
        for (const delivery of page) {
          if (boundary !== null && delivery.seq > boundary) break; // later balls arrive through the buffer
          if (delivery.seq !== expected) throw new SequenceGapError(expected, delivery.seq);
          events.push(serialize(delivery, this.players));
          expected += 1;
        }
        return { events, pageLength: page.length };
      };
      const { events, pageLength } = await this.withRetries(
        "load deliveries",
        boundary === null ? loadPage : () => this.admitted(loadPage),
      );
      for (const event of events) {
        await this.waitForRoom();
        this.ensureOpen();
        this.push({ data: event.data, cursorAfter: event.seq });
        this.cursor = event.seq;
      }
      if (boundary !== null && this.cursor! >= boundary) return;
      if (pageLength < this.limits.pageSize) return;
    }
  }

  /** Runs one database read under a read permit, released when it settles. */
  private async admitted<T>(work: () => Promise<T>): Promise<T> {
    const release = await this.acquireReadPermit();
    try {
      return await work();
    } finally {
      release();
    }
  }

  /** Waits (FIFO) for a read permit; a full waiting queue closes the subscriber as "replay_busy". */
  private acquireReadPermit(): Promise<() => void> {
    const acquired = this.admission.acquire(this.abort.signal);
    if (acquired !== null) return acquired;
    this.log(`subscriber of ${this.feed.matchId}: too many database reads waiting; closing it as busy`);
    this.end("replay_busy");
    throw new SubscriberClosed();
  }

  private async withRetries<T>(what: string, operation: () => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt += 1) {
      this.ensureOpen();
      try {
        return await operation();
      } catch (error) {
        if (isPoolExhausted(error)) {
          // Retrying would only lengthen the pool's queue: shed this subscriber (1013).
          this.log(`subscriber of ${this.feed.matchId}: could not ${what} (${describe(error)}); closing it as overloaded`);
          this.end("overloaded");
          throw new SubscriberClosed();
        }
        if (!isRetryable(error) || attempt >= this.limits.maxSyncAttempts) throw error;
        const delay = fullJitter(backoff(this.limits, attempt), this.retryRandom);
        this.log(`subscriber of ${this.feed.matchId}: could not ${what} (${describe(error)}); retrying in ${delay} ms`);
        await sleep(delay, this.abort.signal);
      }
    }
  }

  private ensureOpen(): void {
    if (this.state === "closed") throw new SubscriberClosed();
  }

  /**
   * Recovery serves at most maxRecoveryBacklog balls behind the feed: a
   * subscriber further behind is reading slower than the match is played, and
   * is closed as a slow consumer rather than replayed from PostgreSQL without
   * end. Checked before every recovery page.
   */
  private ensureBacklogWithinLimit(): void {
    const head = this.feed.lastFetchedSeq;
    if (head === null || head - this.cursor! <= this.limits.maxRecoveryBacklog) return;
    this.log(`subscriber of ${this.feed.matchId}: ${head - this.cursor!} balls behind the feed; closing it as a slow consumer`);
    this.end("slow_consumer");
    throw new SubscriberClosed();
  }

  private fail(error: unknown): void {
    if (error instanceof SubscriberClosed || this.state === "closed") return;
    this.log(`subscriber of ${this.feed.matchId} failed: ${describe(error)}`);
    this.end("unavailable");
  }

  /** Waits until the send queue is at most half full (or the subscriber closed). */
  private waitForRoom(): Promise<void> {
    if (this.queue.length <= this.limits.maxQueuedMessages / 2 || this.state === "closed") return Promise.resolve();
    return new Promise((resolve) => this.roomWaiters.push(resolve));
  }

  private push(message: Outbound): void {
    this.queue.push(message);
    void this.pump();
  }

  /** Sends queued messages one at a time; each send is bounded by sendTimeoutMs. */
  private async pump(): Promise<void> {
    if (this.pumping) return;
    this.pumping = true;
    try {
      while (this.queue.length > 0 && this.state !== "closed") {
        const message = this.queue[0]!;
        const outcome = await this.sendWithTimeout(message.data);
        if (outcome !== "sent") return this.end(outcome);
        this.queue.shift();
        this.sent = message.cursorAfter;
        if (this.queue.length <= this.limits.maxQueuedMessages / 2) this.releaseWaiters();
      }
    } finally {
      this.pumping = false;
    }
  }

  private async sendWithTimeout(data: string): Promise<"sent" | "slow_consumer" | "send_failed"> {
    let timer: NodeJS.Timeout | undefined;
    let onAbort: (() => void) | undefined;
    // Also ends when the subscriber closes, so no timer outlives it.
    const timeout = new Promise<"slow_consumer">((resolve) => {
      timer = setTimeout(() => resolve("slow_consumer"), this.limits.sendTimeoutMs);
      onAbort = () => resolve("slow_consumer");
      this.abort.signal.addEventListener("abort", onAbort, { once: true });
    });
    const sending = (async () => {
      await this.sink.send(data);
      return "sent" as const;
    })().catch(() => "send_failed" as const);
    try {
      return await Promise.race([sending, timeout]);
    } finally {
      clearTimeout(timer);
      if (onAbort) this.abort.signal.removeEventListener("abort", onAbort);
    }
  }

  private releaseWaiters(): void {
    const waiters = this.roomWaiters;
    this.roomWaiters = [];
    for (const resolve of waiters) resolve();
  }

  /** Ends the subscription once; reasons other than "unsubscribed" reach the sink. */
  end(reason: SubscriberCloseReason | "unsubscribed"): void {
    if (this.state === "closed") return;
    this.state = "closed";
    this.abort.abort();
    this.queue.length = 0;
    this.buffer = [];
    this.releaseWaiters();
    this.feed.remove(this);
    if (reason !== "unsubscribed") {
      try {
        this.sink.close(reason);
      } catch (error) {
        this.log(`sink.close failed for a subscriber of ${this.feed.matchId}: ${describe(error)}`);
      }
    }
    this.resolveClosed(reason);
  }
}

class MatchFeed {
  readonly subscribers = new Set<Subscriber>();
  lastFetchedSeq: number | null = null;
  fetching = false;
  private fetchRequested = false;
  private closed = false;
  private readonly abort = new AbortController();
  private loop: Promise<void> = Promise.resolve();

  constructor(
    readonly matchId: string,
    private readonly store: FeedStore,
    private readonly limits: FeedLimits,
    private readonly log: (message: string) => void,
    private readonly logError: (message: string) => void,
    private readonly onEmpty: (feed: MatchFeed) => void,
    private readonly retryRandom: RetryRandom | undefined,
    private readonly players: PlayerDirectory,
  ) {}

  /** A notification: fetch unless the feed has already fetched that seq. */
  notified(seq: number): void {
    if (this.lastFetchedSeq !== null && seq <= this.lastFetchedSeq) return; // stale or duplicate
    this.requestFetch();
  }

  /**
   * Coalescing: at most one fetch runs, plus one more pass if requested
   * meanwhile. `fetching` is set here and cleared by fetchLoop itself, in the
   * same turn as its last `fetchRequested` check, so a request is either
   * seen by the running loop or starts a new one: never lost, never doubled.
   */
  requestFetch(): void {
    if (this.closed || this.lastFetchedSeq === null) return;
    if (this.fetching) {
      this.fetchRequested = true;
      return;
    }
    this.fetching = true;
    this.loop = this.fetchLoop();
  }

  /** The first subscriber to go live positions the feed; then anything newer is fetched. */
  subscriberIsLive(subscriber: Subscriber): void {
    if (this.lastFetchedSeq === null) {
      this.lastFetchedSeq = subscriber.liveCursor;
      this.requestFetch();
    }
  }

  /** Offers a non-ball message to every live subscriber (see Subscriber.offerSide). */
  broadcastSide(data: string): void {
    if (this.closed) return;
    for (const subscriber of [...this.subscribers]) subscriber.offerSide(data);
  }

  get hasLiveSubscribers(): boolean {
    for (const subscriber of this.subscribers) if (subscriber.isLive) return true;
    return false;
  }

  remove(subscriber: Subscriber): void {
    this.subscribers.delete(subscriber);
    if (this.subscribers.size === 0) this.close();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.abort.abort();
    this.onEmpty(this);
  }

  settled(): Promise<void> {
    return this.loop;
  }

  /**
   * A fetch failed permanently: ends every subscriber with "unavailable",
   * whatever its state (live, loading its snapshot, replaying or syncing),
   * so none can go live on this feed, and closes the feed. The next
   * subscription for the match creates a fresh feed. No-op once closed.
   */
  fail(error: unknown, why: string): void {
    if (this.closed) return;
    this.logError(
      `feed ${this.matchId} stopped: fetch after seq ${this.lastFetchedSeq} failed permanently ` +
        `(${describe(error)}; ${why}); closing ${this.subscribers.size} subscriber(s) as unavailable`,
    );
    for (const subscriber of [...this.subscribers]) subscriber.end("unavailable");
    this.close(); // the last removal already closed it, unless there were no subscribers
  }

  private async fetchLoop(): Promise<void> {
    let failures = 0;
    /** Sequence-gap failures since the last successful fetch. */
    let gapFailures = 0;
    try {
      do {
        this.fetchRequested = false;
        try {
          await this.fetchAll();
          failures = 0;
          gapFailures = 0;
        } catch (error) {
          if (this.closed) return;
          const failure = classifyFetchFailure(error);
          if (failure === "gap") gapFailures += 1;
          if (failure === "fatal") return this.fail(error, "not retryable");
          if (gapFailures >= this.limits.maxSyncAttempts) {
            return this.fail(error, `${gapFailures} consecutive attempts`);
          }
          failures += 1;
          const delay = fullJitter(backoff(this.limits, failures), this.retryRandom);
          this.log(`feed ${this.matchId}: fetch after seq ${this.lastFetchedSeq} failed (${describe(error)}); retrying in ${delay} ms`);
          await sleep(delay, this.abort.signal);
          this.fetchRequested = true;
        }
      } while (this.fetchRequested && !this.closed);
    } finally {
      // Synchronous with the loop's exit: no window in which a request is lost.
      this.fetching = false;
    }
  }

  /** Reads every ball after lastFetchedSeq, page by page, and offers each to all subscribers. */
  private async fetchAll(): Promise<void> {
    for (;;) {
      const after = this.lastFetchedSeq!;
      const page = await this.store.loadDeliveriesAfter(this.matchId, after, this.limits.pageSize);
      if (this.closed) return;
      await this.players.ensure(page);
      if (this.closed) return;
      // Validate and serialize the whole page before offering anything.
      const events: FeedEvent[] = [];
      let expected = after + 1;
      for (const delivery of page) {
        if (delivery.seq !== expected) throw new SequenceGapError(expected, delivery.seq);
        events.push(serialize(delivery, this.players));
        expected += 1;
      }
      for (const event of events) {
        for (const subscriber of [...this.subscribers]) subscriber.offer(event);
        this.lastFetchedSeq = event.seq;
      }
      if (page.length < this.limits.pageSize) return;
    }
  }
}

export function createFeedManager(options: FeedManagerOptions): FeedManager {
  const limits: FeedLimits = { ...DEFAULT_FEED_LIMITS, ...options.limits };
  const players = options.players ?? NO_PLAYER_DIRECTORY;
  if (!Number.isInteger(limits.pageSize) || limits.pageSize < 1 || limits.pageSize > MAX_FEED_PAGE_SIZE) {
    throw new RangeError(`pageSize must be an integer from 1 to ${MAX_FEED_PAGE_SIZE}`);
  }
  if (!Number.isInteger(limits.maxRecoveryBacklog) || limits.maxRecoveryBacklog < 1 || limits.maxRecoveryBacklog > INT4_MAX) {
    throw new RangeError(`maxRecoveryBacklog must be an integer from 1 to ${INT4_MAX}`);
  }
  if (!Number.isSafeInteger(limits.maxConcurrentReads) || limits.maxConcurrentReads < 1) {
    throw new RangeError("maxConcurrentReads must be a positive integer");
  }
  if (!Number.isSafeInteger(limits.maxReadWaiters) || limits.maxReadWaiters < 0) {
    throw new RangeError("maxReadWaiters must be a non-negative integer");
  }
  const admission = new ReadAdmission(limits.maxConcurrentReads, limits.maxReadWaiters);
  const log = (message: string) => (options.log ?? console.log)(`[feed] ${message}`);
  const logError = (message: string) => (options.logError ?? options.log ?? console.error)(`[feed] ERROR: ${message}`);
  const feeds = new Map<string, MatchFeed>();
  const closedFeeds = new Set<MatchFeed>();
  let stopped = false;

  /**
   * Leaderboard publishing, per match: one read at a time; notifications
   * during a read coalesce into one more read (of the newest data). Reads
   * run one after another, so each sees at least the data of the one
   * before; a result older than the last one sent (lower asOfSeq) is never
   * sent anyway.
   */
  interface Publisher {
    pendingSeq: number | null;
    lastAsOfSeq: number | null;
    run: Promise<void>;
  }
  const publishers = new Map<string, Publisher>();
  const leaderboardStore = options.leaderboard;

  async function publishLeaderboards(matchId: string, publisher: Publisher): Promise<void> {
    // Starts on a later turn, so onLeaderboardNotification returns before any work.
    await Promise.resolve();
    try {
      while (publisher.pendingSeq !== null && !stopped) {
        const seq = publisher.pendingSeq;
        publisher.pendingSeq = null;
        let data: string | null = null;
        try {
          const leaderboard = await leaderboardStore!.loadLeaderboard(matchId);
          if (leaderboard !== null && (publisher.lastAsOfSeq === null || leaderboard.asOfSeq >= publisher.lastAsOfSeq)) {
            publisher.lastAsOfSeq = leaderboard.asOfSeq;
            data = JSON.stringify(toLeaderboardMessage(leaderboard, seq));
          }
        } catch (error) {
          logError(`leaderboard of ${matchId} after seq ${seq} could not be read or serialized (${describe(error)}); not sent`);
        }
        if (data !== null && !stopped) feeds.get(matchId)?.broadcastSide(data);
      }
    } finally {
      // Same turn as the loop's last check: a request is either seen by the loop or starts a new one.
      if (publishers.get(matchId) === publisher) publishers.delete(matchId);
    }
  }

  const onEmpty = (feed: MatchFeed) => {
    if (feeds.get(feed.matchId) === feed) feeds.delete(feed.matchId);
    closedFeeds.add(feed);
    void feed.settled().finally(() => closedFeeds.delete(feed));
  };

  return {
    subscribe({ matchId, since, sink }) {
      if (stopped) throw new Error("the feed manager is stopped");
      if (typeof matchId !== "string" || matchId.length === 0) throw new RangeError("matchId must be a non-empty string");
      if (since !== null && (!Number.isInteger(since) || since < 0 || since > INT4_MAX)) {
        throw new RangeError(`since must be null or an integer from 0 to ${INT4_MAX}`);
      }
      let feed = feeds.get(matchId);
      if (feed === undefined) {
        feed = new MatchFeed(matchId, options.store, limits, log, logError, onEmpty, options.retryRandom, players);
        feeds.set(matchId, feed);
      }
      const subscriber = new Subscriber(feed, since, sink, limits, options.store, log, admission, options.retryRandom, players);
      feed.subscribers.add(subscriber);
      void subscriber.start(matchId);
      return subscriber;
    },

    onNotification({ matchId, seq }) {
      feeds.get(matchId)?.notified(seq);
    },

    onChatNotification(message) {
      if (stopped) return;
      const feed = feeds.get(message.matchId);
      if (feed === undefined) return;
      let data: string;
      try {
        data = JSON.stringify(toChatEvent(message));
      } catch (error) {
        logError(`chat message ${message.matchId}#${message.seq} could not be serialized (${describe(error)}); not sent`);
        return;
      }
      feed.broadcastSide(data);
    },

    onCommentaryNotification(line) {
      if (stopped) return;
      const feed = feeds.get(line.matchId);
      if (feed === undefined) return;
      let data: string;
      try {
        data = JSON.stringify(toCommentaryEvent(line));
      } catch (error) {
        logError(`commentary for ${line.matchId}#${line.ballSeq} could not be serialized (${describe(error)}); not sent`);
        return;
      }
      feed.broadcastSide(data);
    },

    onLeaderboardNotification({ matchId, seq }) {
      if (stopped || leaderboardStore === undefined) return;
      if (!(feeds.get(matchId)?.hasLiveSubscribers ?? false)) return;
      const running = publishers.get(matchId);
      if (running !== undefined) {
        running.pendingSeq = Math.max(running.pendingSeq ?? 0, seq);
        return;
      }
      const publisher: Publisher = { pendingSeq: seq, lastAsOfSeq: null, run: Promise.resolve() };
      publishers.set(matchId, publisher);
      publisher.run = publishLeaderboards(matchId, publisher);
    },

    onListenerConnected() {
      // Notifications sent while disconnected are lost: re-read every active feed.
      for (const feed of feeds.values()) feed.requestFetch();
    },

    stats() {
      return [...feeds.values()].map((feed) => ({
        matchId: feed.matchId,
        lastFetchedSeq: feed.lastFetchedSeq,
        subscribers: feed.subscribers.size,
        fetching: feed.fetching,
      }));
    },

    readStats() {
      return admission.stats();
    },

    isSaturated() {
      return admission.saturated;
    },

    async stop() {
      if (stopped) return;
      stopped = true;
      const all = [...feeds.values()];
      for (const feed of all) for (const subscriber of [...feed.subscribers]) subscriber.end("shutdown");
      for (const feed of all) feed.close();
      await Promise.allSettled([...[...closedFeeds].map((feed) => feed.settled()), ...[...publishers.values()].map((p) => p.run)]);
    },
  };
}
