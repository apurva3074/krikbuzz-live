import { describe, expect, it } from "vitest";
import { AppError } from "../../src/errors/AppError.js";
import { ChatRateLimiter, DEFAULT_CHAT_RATE_LIMITS } from "../../src/modules/chat/chat.rate-limit.js";

function clock() {
  let now = 1_000_000;
  return { now: () => now, advance: (ms: number) => (now += ms) };
}

function refused(run: () => unknown): AppError {
  try {
    run();
  } catch (error) {
    if (error instanceof AppError) return error;
    throw error;
  }
  throw new Error("expected 429");
}

describe("ChatRateLimiter (5 per 10 s, 30 per minute)", () => {
  it("allows 5 messages in 10 seconds, refuses the 6th with 429 and Retry-After", () => {
    const c = clock();
    const limiter = new ChatRateLimiter(undefined, c.now);
    for (let i = 0; i < 5; i += 1) {
      limiter.begin("u1");
      c.advance(1_000);
    }
    const error = refused(() => limiter.begin("u1"));
    expect(error.status).toBe(429);
    expect(error.code).toBe("TOO_MANY_REQUESTS");
    expect(error.headers).toEqual({ "Retry-After": "5" }); // the first send leaves the window at t+10 s
  });

  it("is a sliding window: a slot frees up as the oldest send ages out", () => {
    const c = clock();
    const limiter = new ChatRateLimiter(undefined, c.now);
    for (let i = 0; i < 5; i += 1) limiter.begin("u1");
    c.advance(10_001);
    expect(() => limiter.begin("u1")).not.toThrow();
  });

  it("uses exactly the approved limits: 5 per 10 s and 30 per minute", () => {
    expect(DEFAULT_CHAT_RATE_LIMITS).toEqual([
      { max: 5, windowMs: 10_000 },
      { max: 30, windowMs: 60_000 },
    ]);
  });

  it("enforces the longer window even when the shorter one has room", () => {
    const c = clock();
    const limiter = new ChatRateLimiter([{ max: 2, windowMs: 1_000 }, { max: 3, windowMs: 10_000 }], c.now);
    for (let i = 0; i < 3; i += 1) {
      limiter.begin("u1");
      c.advance(1_001); // the 1 s window always has room
    }
    const error = refused(() => limiter.begin("u1"));
    expect(error.headers).toEqual({ "Retry-After": "7" }); // the first send leaves the 10 s window at t+10 s
    c.advance(7_000);
    expect(() => limiter.begin("u1")).not.toThrow();
  });

  it("limits each user separately", () => {
    const limiter = new ChatRateLimiter(undefined, clock().now);
    for (let i = 0; i < 5; i += 1) limiter.begin("u1");
    expect(() => limiter.begin("u2")).not.toThrow();
  });

  it("a released attempt (server error) does not count; release is idempotent", () => {
    const limiter = new ChatRateLimiter(undefined, clock().now);
    for (let i = 0; i < 10; i += 1) {
      const release = limiter.begin("u1");
      release();
      release();
    }
    expect(() => limiter.begin("u1")).not.toThrow();
  });

  it("counts concurrent attempts when they begin", () => {
    const limiter = new ChatRateLimiter(undefined, clock().now);
    for (let i = 0; i < 5; i += 1) limiter.begin("u1");
    expect(refused(() => limiter.begin("u1")).status).toBe(429);
  });

  it("bounds memory by forgetting the least recently active users", () => {
    const limiter = new ChatRateLimiter(undefined, clock().now, 10);
    for (let i = 0; i < 50; i += 1) limiter.begin(`u${i}`);
    expect(limiter.size).toBeLessThanOrEqual(10);
  });

  it("rejects invalid limits", () => {
    expect(() => new ChatRateLimiter([])).toThrow(RangeError);
    expect(() => new ChatRateLimiter([{ max: 0, windowMs: 1 }])).toThrow(RangeError);
  });
});
