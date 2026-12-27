/**
 * Per-match send queue, in process, BEFORE any database connection is taken.
 *
 * Sends for one match run one at a time, in arrival order; different matches
 * run concurrently. A waiting send holds no database connection, so a burst
 * on one match uses at most one main-pool connection per instance and cannot
 * starve ball reads or predictions. The database advisory lock in
 * krikbuzz_chat_send stays the correctness mechanism across instances; this
 * queue only protects the pool.
 *
 * Bounded: at most `maxPendingPerMatch` sends per match (waiting or running)
 * and `maxPendingTotal` in all; more are refused at once with
 * ChatQueueFullError. A failed send settles like a successful one, so it never
 * blocks the sends behind it. A match's entry is deleted as soon as its last
 * pending send settles, so memory is bounded by the pending limits.
 */

export const DEFAULT_MAX_PENDING_PER_MATCH = 50;
export const DEFAULT_MAX_PENDING_TOTAL = 2_000;

export class ChatQueueFullError extends Error {
  constructor(readonly scope: "match" | "total") {
    super(scope === "match" ? "too many chat messages are waiting for this match" : "too many chat messages are waiting");
    this.name = "ChatQueueFullError";
  }
}

interface MatchQueue {
  /** Settles when the last queued send has settled (never rejects). */
  tail: Promise<void>;
  pending: number;
}

export interface ChatSendQueueOptions {
  maxPendingPerMatch?: number;
  maxPendingTotal?: number;
}

export class ChatSendQueue {
  private readonly queues = new Map<string, MatchQueue>();
  private total = 0;
  readonly maxPendingPerMatch: number;
  readonly maxPendingTotal: number;

  constructor(options: ChatSendQueueOptions = {}) {
    this.maxPendingPerMatch = options.maxPendingPerMatch ?? DEFAULT_MAX_PENDING_PER_MATCH;
    this.maxPendingTotal = options.maxPendingTotal ?? DEFAULT_MAX_PENDING_TOTAL;
    for (const value of [this.maxPendingPerMatch, this.maxPendingTotal]) {
      if (!Number.isSafeInteger(value) || value < 1) throw new RangeError("chat queue limits must be positive integers");
    }
  }

  /** Runs `task` after every earlier send of `matchId` has settled; throws ChatQueueFullError at once when full. */
  run<T>(matchId: string, task: () => Promise<T>): Promise<T> {
    const queue = this.queues.get(matchId) ?? { tail: Promise.resolve(), pending: 0 };
    if (queue.pending >= this.maxPendingPerMatch) return Promise.reject(new ChatQueueFullError("match"));
    if (this.total >= this.maxPendingTotal) return Promise.reject(new ChatQueueFullError("total"));
    queue.pending += 1;
    this.total += 1;
    this.queues.set(matchId, queue);

    const result = queue.tail.then(() => task());
    const settled = result.then(
      () => undefined,
      () => undefined,
    );
    queue.tail = settled;
    void settled.then(() => {
      queue.pending -= 1;
      this.total -= 1;
      // Only the queue's own last send removes it (a newer send would have replaced the tail).
      if (queue.pending === 0 && this.queues.get(matchId) === queue) this.queues.delete(matchId);
    });
    return result;
  }

  /** Pending sends (waiting or running), in all or for one match. */
  pending(matchId?: string): number {
    return matchId === undefined ? this.total : (this.queues.get(matchId)?.pending ?? 0);
  }

  /** Matches with pending sends (for tests and diagnostics). */
  get size(): number {
    return this.queues.size;
  }
}
