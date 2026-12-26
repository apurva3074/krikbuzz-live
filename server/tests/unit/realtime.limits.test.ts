import { describe, expect, it, vi } from "vitest";
import {
  type ConnectionLease,
  type ConnectionLimiterOptions,
  createConnectionLimiter,
} from "../../src/modules/realtime/realtime.limits.js";

const LIMITS: ConnectionLimiterOptions = {
  maxConnectionsPerIp: 3,
  maxUnauthenticatedPerIp: 2,
  maxConnectionsPerUser: 2,
  maxUpgradesPerIpPerMinute: 30,
};

function limiter(options: Partial<ConnectionLimiterOptions> = {}) {
  const clock = { now: 1_000_000 };
  const instance = createConnectionLimiter({ ...LIMITS, now: () => clock.now, ...options });
  return { limiter: instance, clock };
}

function acquire(l: ReturnType<typeof createConnectionLimiter>, key: string): ConnectionLease {
  const result = l.tryAcquire(key);
  if (!result.ok) throw new Error(`refused: ${result.reason}`);
  return result.lease;
}

const EMPTY = { ips: 0, users: 0, connections: 0, unauthenticated: 0, rateKeys: 0 };

describe("connection limits per address", () => {
  it("refuses an address at its unauthenticated limit", () => {
    const { limiter: l } = limiter();
    acquire(l, "a");
    acquire(l, "a");
    expect(l.tryAcquire("a")).toEqual({ ok: false, reason: "ip_unauthenticated" });
    expect(l.tryAcquire("b").ok).toBe(true); // other addresses are independent
  });

  it("frees the unauthenticated slot on authentication but keeps the connection slot", () => {
    const { limiter: l } = limiter();
    const first = acquire(l, "a");
    acquire(l, "a");
    first.markAuthenticated();
    first.markAuthenticated(); // idempotent
    expect(l.stats()).toMatchObject({ connections: 2, unauthenticated: 1 });
    const third = acquire(l, "a");
    third.markAuthenticated();
    expect(l.tryAcquire("a")).toEqual({ ok: false, reason: "ip_connections" }); // 3 open
  });

  it("refuses an address at its connection limit even when all are authenticated", () => {
    const { limiter: l } = limiter();
    for (let i = 0; i < 3; i += 1) acquire(l, "a").markAuthenticated();
    expect(l.tryAcquire("a")).toEqual({ ok: false, reason: "ip_connections" });
  });

  it("gives every slot back on release, once, and leaves no empty entries", () => {
    const { limiter: l } = limiter();
    const unauth = acquire(l, "a");
    const auth = acquire(l, "a");
    auth.markAuthenticated();
    expect(auth.acquireUser("u1")).toBe(true);
    expect(l.stats()).toMatchObject({ ips: 1, users: 1, connections: 2, unauthenticated: 1 });

    unauth.release();
    unauth.release();
    auth.release();
    auth.release();
    expect(l.stats()).toEqual({ ...EMPTY });
    // Releasing twice did not free extra slots: the limits still hold.
    acquire(l, "a");
    acquire(l, "a");
    expect(l.tryAcquire("a").ok).toBe(false);
  });

  it("a refused acquisition takes nothing", () => {
    const { limiter: l } = limiter();
    acquire(l, "a");
    acquire(l, "a");
    expect(l.tryAcquire("a").ok).toBe(false);
    expect(l.stats()).toMatchObject({ connections: 2, unauthenticated: 2 });
  });

  it("markAuthenticated after release changes nothing", () => {
    const { limiter: l } = limiter();
    const lease = acquire(l, "a");
    lease.release();
    lease.markAuthenticated();
    expect(l.stats()).toEqual({ ...EMPTY });
  });
});

describe("connection limits per user", () => {
  it("refuses a user at the limit and accepts other users", () => {
    const { limiter: l } = limiter({ maxConnectionsPerIp: 10, maxUnauthenticatedPerIp: 10 });
    expect(acquire(l, "a").acquireUser("u1")).toBe(true);
    expect(acquire(l, "b").acquireUser("u1")).toBe(true);
    const third = acquire(l, "c");
    expect(third.acquireUser("u1")).toBe(false);
    expect(third.acquireUser("u2")).toBe(true);
  });

  it("takes one slot when the same lease acquires the same user twice", () => {
    const { limiter: l } = limiter({ maxConnectionsPerIp: 10, maxUnauthenticatedPerIp: 10 });
    const lease = acquire(l, "a");
    expect(lease.acquireUser("u1")).toBe(true);
    expect(lease.acquireUser("u1")).toBe(true);
    expect(lease.acquireUser("u2")).toBe(false); // a lease holds one user
    expect(acquire(l, "a").acquireUser("u1")).toBe(true); // the 2nd slot was still free
  });

  it("frees the user's slot when the lease is released", () => {
    const { limiter: l } = limiter({ maxConnectionsPerIp: 10, maxUnauthenticatedPerIp: 10 });
    const first = acquire(l, "a");
    first.acquireUser("u1");
    acquire(l, "a").acquireUser("u1");
    const third = acquire(l, "a");
    expect(third.acquireUser("u1")).toBe(false);
    first.release();
    expect(third.acquireUser("u1")).toBe(true);
  });

  it("a released lease cannot take a user slot", () => {
    const { limiter: l } = limiter();
    const lease = acquire(l, "a");
    lease.release();
    expect(lease.acquireUser("u1")).toBe(false);
    expect(l.stats().users).toBe(0);
  });
});

describe("upgrade rate limit", () => {
  it("allows the per-minute budget, then refuses with the time until one attempt is available", () => {
    const { limiter: l } = limiter();
    for (let i = 0; i < 30; i += 1) expect(l.recordAttempt("a")).toEqual({ ok: true });
    expect(l.recordAttempt("a")).toEqual({ ok: false, reason: "rate_limited", retryAfterSeconds: 2 });
    expect(l.recordAttempt("b")).toEqual({ ok: true }); // budgets are per address
  });

  it("refills the budget over time (30 per minute is one every 2 s)", () => {
    const { limiter: l, clock } = limiter();
    for (let i = 0; i < 30; i += 1) l.recordAttempt("a");
    clock.now += 1_999;
    expect(l.recordAttempt("a")).toMatchObject({ ok: false, retryAfterSeconds: 1 });
    clock.now += 2_000;
    expect(l.recordAttempt("a")).toEqual({ ok: true });
    expect(l.recordAttempt("a").ok).toBe(false);
    clock.now += 60_000;
    for (let i = 0; i < 30; i += 1) expect(l.recordAttempt("a").ok).toBe(true);
    expect(l.recordAttempt("a").ok).toBe(false); // never more than one minute's budget
  });

  it("counts refused attempts, so retrying early does not help", () => {
    const { limiter: l, clock } = limiter({ maxUpgradesPerIpPerMinute: 1 });
    expect(l.recordAttempt("a").ok).toBe(true);
    for (let i = 0; i < 5; i += 1) {
      clock.now += 10_000;
      expect(l.recordAttempt("a").ok).toBe(false);
    }
  });

  it("does not refill when the clock goes backwards", () => {
    const { limiter: l, clock } = limiter({ maxUpgradesPerIpPerMinute: 1 });
    l.recordAttempt("a");
    clock.now -= 3_600_000;
    expect(l.recordAttempt("a").ok).toBe(false);
  });

  it("is independent of connection leases", () => {
    const { limiter: l } = limiter({ maxUpgradesPerIpPerMinute: 1 });
    l.recordAttempt("a");
    acquire(l, "a").release();
    expect(l.recordAttempt("a").ok).toBe(false);
  });
});

describe("rate table memory bound", () => {
  it("never tracks more than maxTrackedRateKeys addresses", () => {
    const { limiter: l } = limiter({ maxTrackedRateKeys: 100 });
    for (let i = 0; i < 5_000; i += 1) {
      l.recordAttempt(`10.0.${i >> 8}.${i & 255}`);
      expect(l.stats().rateKeys).toBeLessThanOrEqual(100);
    }
    expect(l.stats().rateKeys).toBe(100);
  });

  it("evicts the least recently used address when full", () => {
    const { limiter: l } = limiter({ maxTrackedRateKeys: 3, maxUpgradesPerIpPerMinute: 1 });
    l.recordAttempt("a");
    l.recordAttempt("b");
    l.recordAttempt("c");
    expect(l.recordAttempt("a").ok).toBe(false); // "a" is now the most recent
    l.recordAttempt("d"); // evicts "b", the least recently used
    expect(l.recordAttempt("c").ok).toBe(false);
    expect(l.recordAttempt("a").ok).toBe(false);
    expect(l.recordAttempt("b").ok).toBe(true); // forgotten: a fresh budget
  });

  it("drops entries whose budget has fully refilled, without timers", () => {
    vi.useFakeTimers();
    try {
      const { limiter: l, clock } = limiter();
      for (let i = 0; i < 20; i += 1) l.recordAttempt(`k${i}`);
      expect(l.stats().rateKeys).toBe(20);
      clock.now += 60_000; // every budget is full again
      for (let i = 0; i < 3; i += 1) l.recordAttempt("fresh");
      expect(l.stats().rateKeys).toBe(1); // 8 checked per attempt: all 20 swept
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps an entry that is still refilling", () => {
    const { limiter: l, clock } = limiter({ maxUpgradesPerIpPerMinute: 1 });
    l.recordAttempt("a");
    clock.now += 30_000;
    l.recordAttempt("b");
    expect(l.recordAttempt("a").ok).toBe(false);
  });

  it("returns to an empty state", () => {
    const { limiter: l, clock } = limiter();
    const lease = acquire(l, "a");
    lease.markAuthenticated();
    lease.acquireUser("u1");
    l.recordAttempt("a");
    lease.release();
    clock.now += 60_000;
    l.recordAttempt("b");
    clock.now += 60_000;
    l.recordAttempt("c");
    expect(l.stats()).toEqual({ ...EMPTY, rateKeys: 1 });
  });
});

describe("options", () => {
  it.each([
    ["maxConnectionsPerIp", 0],
    ["maxUnauthenticatedPerIp", -1],
    ["maxConnectionsPerUser", 1.5],
    ["maxUpgradesPerIpPerMinute", Number.NaN],
    ["maxTrackedRateKeys", 0],
  ] as const)("rejects %s = %s", (name, value) => {
    expect(() => createConnectionLimiter({ ...LIMITS, [name]: value })).toThrow(RangeError);
  });
});
