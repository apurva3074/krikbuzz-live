/**
 * Chat send rate limits, in memory, per user, per server instance: at most
 * 5 messages in any 10 seconds and 30 in any minute (sliding windows). An
 * attempt is counted when it begins (so concurrent sends cannot exceed the
 * limit) and returned only when it ends in a server error.
 */
import { AppError } from "../../errors/AppError.js";

export interface ChatRateLimit {
  max: number;
  windowMs: number;
}

export const DEFAULT_CHAT_RATE_LIMITS: readonly ChatRateLimit[] = Object.freeze([
  { max: 5, windowMs: 10_000 },
  { max: 30, windowMs: 60_000 },
]);

export function tooManyChatMessages(retryAfterMs: number): AppError {
  const seconds = Math.max(1, Math.ceil(retryAfterMs / 1000));
  return new AppError(429, "TOO_MANY_REQUESTS", "You are sending messages too quickly. Try again shortly.", undefined, {
    headers: { "Retry-After": String(seconds) },
  });
}

export class ChatRateLimiter {
  /** Send times per user, oldest first, only within the longest window. */
  private readonly sends = new Map<string, number[]>();
  private readonly longest: number;

  constructor(
    private readonly limits: readonly ChatRateLimit[] = DEFAULT_CHAT_RATE_LIMITS,
    private readonly now: () => number = Date.now,
    private readonly maxTrackedUsers = 100_000,
  ) {
    if (limits.length === 0 || !limits.every((l) => Number.isSafeInteger(l.max) && l.max >= 1 && Number.isSafeInteger(l.windowMs) && l.windowMs >= 1)) {
      throw new RangeError("chat rate limits must be positive integers");
    }
    this.longest = Math.max(...limits.map((l) => l.windowMs));
  }

  /** Counts a send for `userId`, or throws 429 with Retry-After. Returns a release for server errors. */
  begin(userId: string): () => void {
    const now = this.now();
    const times = (this.sends.get(userId) ?? []).filter((t) => t > now - this.longest);
    let retryAfterMs = 0;
    for (const { max, windowMs } of this.limits) {
      const inWindow = times.filter((t) => t > now - windowMs);
      if (inWindow.length >= max) retryAfterMs = Math.max(retryAfterMs, inWindow[inWindow.length - max]! + windowMs - now);
    }
    if (retryAfterMs > 0) {
      this.sends.set(userId, times);
      throw tooManyChatMessages(retryAfterMs);
    }
    times.push(now);
    this.sends.delete(userId); // re-insert: Map order = least recently active first
    this.sends.set(userId, times);
    if (this.sends.size > this.maxTrackedUsers) this.sends.delete(this.sends.keys().next().value!);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const current = this.sends.get(userId);
      const i = current?.lastIndexOf(now) ?? -1;
      if (current && i !== -1) current.splice(i, 1);
    };
  }

  get size(): number {
    return this.sends.size;
  }
}
