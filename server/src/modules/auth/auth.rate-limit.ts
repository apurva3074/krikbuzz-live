/**
 * Failed-login rate limiting, in memory, per server instance.
 *
 * Three fixed-window counters per login attempt (docs/authentication.md):
 * - email + client address: one client guessing one account's password;
 * - client address: one client trying many accounts (credential stuffing);
 * - email: many clients trying one account (a distributed guess). Its limit
 *   is deliberately high, so an attacker cannot easily lock a victim out.
 *
 * A counter counts attempts that have not succeeded: begin() reserves one on
 * every counter BEFORE the password is checked, so concurrent requests can
 * never exceed a limit; failed() keeps it, succeeded() clears the email +
 * address and email counters (and returns its address reservation), and
 * abandoned() (an unexpected error, not a wrong password) returns every
 * reservation. A counter at its limit refuses further attempts with
 * 429 TOO_MANY_REQUESTS and Retry-After until its window ends.
 *
 * The refusal is decided before any database read and is identical for
 * registered and unknown emails, so it reveals nothing about accounts.
 * Signup is not limited here. With several instances each keeps its own
 * counters (like the WebSocket limits): a client can make up to N times the
 * limits across N instances.
 */
import { AppError } from "../../errors/AppError.js";

export interface LoginRateLimitConfig {
  maxFailuresPerEmailAndIp: number;
  maxFailuresPerIp: number;
  maxFailuresPerEmail: number;
  windowMs: number;
  /**
   * Upper bound on tracked counters (memory). Past it, expired counters are
   * dropped first, then the oldest. Default 100 000.
   */
  maxTrackedKeys?: number;
}

export interface LoginAttempt {
  /** The credentials were valid. */
  succeeded(): void;
  /** The credentials were wrong (401). */
  failed(): void;
  /** The attempt ended in an unexpected error: it does not count. */
  abandoned(): void;
}

interface Counter {
  count: number;
  resetAt: number;
}

const DEFAULT_MAX_TRACKED_KEYS = 100_000;

export function tooManyLoginAttempts(retryAfterMs: number): AppError {
  const seconds = Math.max(1, Math.ceil(retryAfterMs / 1000));
  return new AppError(429, "TOO_MANY_REQUESTS", "Too many failed login attempts. Try again later.", undefined, {
    headers: { "Retry-After": String(seconds) },
  });
}

export class LoginRateLimiter {
  private readonly counters = new Map<string, Counter>();
  private readonly maxTrackedKeys: number;

  constructor(
    private readonly config: LoginRateLimitConfig,
    private readonly now: () => number = Date.now,
  ) {
    const limits = [config.maxFailuresPerEmailAndIp, config.maxFailuresPerIp, config.maxFailuresPerEmail];
    if (!limits.every((limit) => Number.isSafeInteger(limit) && limit >= 1)) {
      throw new RangeError("login failure limits must be positive integers");
    }
    if (!Number.isSafeInteger(config.windowMs) || config.windowMs < 1) throw new RangeError("windowMs must be a positive integer");
    this.maxTrackedKeys = config.maxTrackedKeys ?? DEFAULT_MAX_TRACKED_KEYS;
  }

  /** Counters currently tracked (for tests and diagnostics). */
  get size(): number {
    return this.counters.size;
  }

  /**
   * Reserves an attempt for `email` (already normalised) from `address`
   * (the client's limit key), or throws 429 when a counter is at its limit.
   */
  begin(email: string, address: string): LoginAttempt {
    const now = this.now();
    const keys = {
      pair: `pair:${address}\u0000${email}`,
      ip: `ip:${address}`,
      email: `email:${email}`,
    };
    const limits = {
      pair: this.config.maxFailuresPerEmailAndIp,
      ip: this.config.maxFailuresPerIp,
      email: this.config.maxFailuresPerEmail,
    };

    let retryAfterMs = 0;
    for (const name of ["pair", "ip", "email"] as const) {
      const counter = this.current(keys[name], now);
      if (counter !== null && counter.count >= limits[name]) retryAfterMs = Math.max(retryAfterMs, counter.resetAt - now);
    }
    if (retryAfterMs > 0) throw tooManyLoginAttempts(retryAfterMs);

    const reserved = {
      pair: this.increment(keys.pair, now),
      ip: this.increment(keys.ip, now),
      email: this.increment(keys.email, now),
    };
    this.enforceBound(now);

    let settled = false;
    const settle = (action: () => void) => {
      if (settled) return;
      settled = true;
      action();
    };
    return {
      failed: () => settle(() => {}),
      succeeded: () =>
        settle(() => {
          this.clear(keys.pair, reserved.pair);
          this.clear(keys.email, reserved.email);
          this.release(keys.ip, reserved.ip);
        }),
      abandoned: () =>
        settle(() => {
          this.release(keys.pair, reserved.pair);
          this.release(keys.ip, reserved.ip);
          this.release(keys.email, reserved.email);
        }),
    };
  }

  /** The counter of `key` in its current window, or null (an expired one is dropped). */
  private current(key: string, now: number): Counter | null {
    const counter = this.counters.get(key);
    if (counter === undefined) return null;
    if (counter.resetAt <= now) {
      this.counters.delete(key);
      return null;
    }
    return counter;
  }

  private increment(key: string, now: number): Counter {
    const existing = this.current(key, now);
    if (existing !== null) {
      existing.count += 1;
      return existing;
    }
    const counter: Counter = { count: 1, resetAt: now + this.config.windowMs };
    this.counters.set(key, counter);
    return counter;
  }

  /** Drops the counter, if it is still the window the attempt was counted in. */
  private clear(key: string, counter: Counter): void {
    if (this.counters.get(key) === counter) this.counters.delete(key);
  }

  /** Returns one reservation to the window it was taken from. */
  private release(key: string, counter: Counter): void {
    if (this.counters.get(key) !== counter) return;
    counter.count -= 1;
    if (counter.count <= 0) this.counters.delete(key);
  }

  private enforceBound(now: number): void {
    if (this.counters.size <= this.maxTrackedKeys) return;
    for (const [key, counter] of this.counters) {
      if (counter.resetAt <= now) this.counters.delete(key);
    }
    // Still too many: forget the oldest windows (Map keeps insertion order).
    for (const key of this.counters.keys()) {
      if (this.counters.size <= this.maxTrackedKeys) break;
      this.counters.delete(key);
    }
  }
}
