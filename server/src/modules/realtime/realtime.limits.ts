/**
 * Per-IP and per-user WebSocket connection limits, and the per-IP upgrade rate
 * limit (docs/realtime.md). In memory and per instance: with N instances the
 * effective limits are N times these.
 *
 * Every operation is synchronous, so a check and its increment cannot be
 * separated by another connection: the gateway calls them with no `await` in
 * between. Keys are client address keys (realtime.client-address.ts: IPv4
 * addresses and IPv6 /64 prefixes) and user ids.
 *
 * Memory is bounded: connection counters exist only while a lease holds them,
 * and the rate table keeps at most `maxTrackedRateKeys` entries (least recently
 * used evicted first; entries whose budget has fully refilled are dropped, since
 * they behave exactly like an absent entry). No timers are used.
 */

export interface ConnectionLimiterOptions {
  /** Open connections (authenticated or not, including pending upgrades) per address key. */
  maxConnectionsPerIp: number;
  /** Connections per address key that have not authenticated yet. */
  maxUnauthenticatedPerIp: number;
  /** Authenticated connections per user. */
  maxConnectionsPerUser: number;
  /** Upgrade attempts per address key per minute, refused or not (token bucket). */
  maxUpgradesPerIpPerMinute: number;
  /** Address keys whose upgrade rate is tracked at once. */
  maxTrackedRateKeys?: number;
  /** Clock in milliseconds (tests). */
  now?: () => number;
}

export const DEFAULT_MAX_TRACKED_RATE_KEYS = 10_000;

/** Rate-table entries checked for removal on every attempt (and before evicting). */
const SWEEP_PER_ATTEMPT = 8;
const SWEEP_BEFORE_EVICT = 64;
const MINUTE_MS = 60_000;

export type AttemptResult = { ok: true } | { ok: false; reason: "rate_limited"; retryAfterSeconds: number };
export type AcquireResult =
  | { ok: true; lease: ConnectionLease }
  | { ok: false; reason: "ip_connections" | "ip_unauthenticated" };

/** The slots one socket holds. Every method may be called any number of times. */
export interface ConnectionLease {
  /** Gives back the address's unauthenticated slot; its connection slot is kept. */
  markAuthenticated(): void;
  /**
   * Takes a connection slot for `userId`; false if the user already has the
   * maximum (or the lease was released, or holds another user).
   */
  acquireUser(userId: string): boolean;
  /** Gives back everything the lease holds. Only the first call has an effect. */
  release(): void;
}

export interface ConnectionLimiterStats {
  /** Address keys with at least one connection. */
  ips: number;
  /** Users with at least one authenticated connection. */
  users: number;
  connections: number;
  unauthenticated: number;
  /** Entries in the upgrade rate table. */
  rateKeys: number;
}

export interface ConnectionLimiter {
  /** Counts one upgrade attempt against the address's budget. */
  recordAttempt(key: string): AttemptResult;
  /** Takes a connection slot and an unauthenticated slot for the address. */
  tryAcquire(key: string): AcquireResult;
  stats(): ConnectionLimiterStats;
}

interface AddressCount {
  connections: number;
  unauthenticated: number;
}

interface Bucket {
  tokens: number;
  updatedAt: number;
}

function assertPositiveInteger(name: string, value: number): void {
  if (!Number.isSafeInteger(value) || value < 1) throw new RangeError(`${name} must be a positive integer`);
}

export function createConnectionLimiter(options: ConnectionLimiterOptions): ConnectionLimiter {
  const maxPerIp = options.maxConnectionsPerIp;
  const maxUnauthenticatedPerIp = options.maxUnauthenticatedPerIp;
  const maxPerUser = options.maxConnectionsPerUser;
  const capacity = options.maxUpgradesPerIpPerMinute;
  const maxRateKeys = options.maxTrackedRateKeys ?? DEFAULT_MAX_TRACKED_RATE_KEYS;
  assertPositiveInteger("maxConnectionsPerIp", maxPerIp);
  assertPositiveInteger("maxUnauthenticatedPerIp", maxUnauthenticatedPerIp);
  assertPositiveInteger("maxConnectionsPerUser", maxPerUser);
  assertPositiveInteger("maxUpgradesPerIpPerMinute", capacity);
  assertPositiveInteger("maxTrackedRateKeys", maxRateKeys);
  const now = options.now ?? Date.now;
  const refillPerMs = capacity / MINUTE_MS;

  const addresses = new Map<string, AddressCount>();
  const users = new Map<string, number>();
  /** Least recently used first: every access deletes and re-inserts its key. */
  const rate = new Map<string, Bucket>();
  let connections = 0;
  let unauthenticated = 0;

  const tokensAt = (bucket: Bucket, at: number) =>
    Math.min(capacity, bucket.tokens + Math.max(0, at - bucket.updatedAt) * refillPerMs);

  /** Drops up to `limit` of the oldest entries whose budget is full again. */
  function sweep(at: number, limit: number): void {
    let checked = 0;
    for (const [key, bucket] of rate) {
      if (checked >= limit) break;
      checked += 1;
      if (tokensAt(bucket, at) >= capacity) rate.delete(key);
    }
  }

  function leaseFor(key: string): ConnectionLease {
    let released = false;
    let authenticated = false;
    let user: string | null = null;
    return {
      markAuthenticated() {
        if (released || authenticated) return;
        authenticated = true;
        addresses.get(key)!.unauthenticated -= 1;
        unauthenticated -= 1;
      },
      acquireUser(userId) {
        if (released) return false;
        if (user !== null) return user === userId;
        const count = users.get(userId) ?? 0;
        if (count >= maxPerUser) return false;
        users.set(userId, count + 1);
        user = userId;
        return true;
      },
      release() {
        if (released) return;
        released = true;
        const count = addresses.get(key)!;
        count.connections -= 1;
        connections -= 1;
        if (!authenticated) {
          count.unauthenticated -= 1;
          unauthenticated -= 1;
        }
        if (count.connections === 0) addresses.delete(key);
        if (user !== null) {
          const remaining = users.get(user)! - 1;
          if (remaining === 0) users.delete(user);
          else users.set(user, remaining);
        }
      },
    };
  }

  return {
    recordAttempt(key) {
      const at = now();
      const existing = rate.get(key);
      let tokens: number;
      if (existing) {
        rate.delete(key);
        tokens = tokensAt(existing, at);
      } else {
        if (rate.size >= maxRateKeys) {
          sweep(at, SWEEP_BEFORE_EVICT);
          // Still full: forget the least recently used address.
          if (rate.size >= maxRateKeys) rate.delete(rate.keys().next().value!);
        }
        tokens = capacity;
      }
      const allowed = tokens >= 1;
      if (allowed) tokens -= 1;
      rate.set(key, { tokens, updatedAt: at });
      sweep(at, SWEEP_PER_ATTEMPT);
      if (allowed) return { ok: true };
      return { ok: false, reason: "rate_limited", retryAfterSeconds: Math.max(1, Math.ceil((1 - tokens) / refillPerMs / 1_000)) };
    },

    tryAcquire(key) {
      const count = addresses.get(key) ?? { connections: 0, unauthenticated: 0 };
      if (count.connections >= maxPerIp) return { ok: false, reason: "ip_connections" };
      if (count.unauthenticated >= maxUnauthenticatedPerIp) return { ok: false, reason: "ip_unauthenticated" };
      count.connections += 1;
      count.unauthenticated += 1;
      addresses.set(key, count);
      connections += 1;
      unauthenticated += 1;
      return { ok: true, lease: leaseFor(key) };
    },

    stats() {
      return { ips: addresses.size, users: users.size, connections, unauthenticated, rateKeys: rate.size };
    },
  };
}
