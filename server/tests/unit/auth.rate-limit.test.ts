import { describe, expect, it } from "vitest";
import { AppError } from "../../src/errors/AppError.js";
import { LoginRateLimiter } from "../../src/modules/auth/auth.rate-limit.js";

function limiter(overrides: Partial<ConstructorParameters<typeof LoginRateLimiter>[0]> = {}) {
  let now = 1_000_000;
  const instance = new LoginRateLimiter(
    { maxFailuresPerEmailAndIp: 3, maxFailuresPerIp: 10, maxFailuresPerEmail: 6, windowMs: 60_000, ...overrides },
    () => now,
  );
  return { instance, advance: (ms: number) => (now += ms) };
}

function blocked(run: () => unknown): AppError {
  try {
    run();
  } catch (error) {
    if (error instanceof AppError) return error;
    throw error;
  }
  throw new Error("expected the attempt to be refused");
}

const fail = (l: LoginRateLimiter, email: string, ip: string) => l.begin(email, ip).failed();

describe("LoginRateLimiter", () => {
  it("refuses with 429 TOO_MANY_REQUESTS and Retry-After once email + address reaches its limit", () => {
    const { instance } = limiter();
    for (let i = 0; i < 3; i += 1) fail(instance, "a@x.com", "1.1.1.1");
    const error = blocked(() => instance.begin("a@x.com", "1.1.1.1"));
    expect(error.status).toBe(429);
    expect(error.code).toBe("TOO_MANY_REQUESTS");
    expect(error.headers).toEqual({ "Retry-After": "60" });
  });

  it("keeps other addresses and other emails usable", () => {
    const { instance } = limiter();
    for (let i = 0; i < 3; i += 1) fail(instance, "a@x.com", "1.1.1.1");
    expect(() => instance.begin("a@x.com", "2.2.2.2").failed()).not.toThrow();
    expect(() => instance.begin("b@x.com", "1.1.1.1").failed()).not.toThrow();
  });

  it("limits one address across many emails", () => {
    const { instance } = limiter();
    for (let i = 0; i < 10; i += 1) fail(instance, `user${i}@x.com`, "1.1.1.1");
    expect(blocked(() => instance.begin("fresh@x.com", "1.1.1.1")).status).toBe(429);
    expect(() => instance.begin("fresh@x.com", "9.9.9.9")).not.toThrow();
  });

  it("limits one email across many addresses", () => {
    const { instance } = limiter();
    for (let i = 0; i < 6; i += 1) fail(instance, "victim@x.com", `10.0.0.${i}`);
    expect(blocked(() => instance.begin("victim@x.com", "10.0.0.99")).status).toBe(429);
  });

  it("a success clears the email + address and email counters", () => {
    const { instance } = limiter();
    fail(instance, "a@x.com", "1.1.1.1");
    fail(instance, "a@x.com", "1.1.1.1");
    instance.begin("a@x.com", "1.1.1.1").succeeded();
    for (let i = 0; i < 3; i += 1) fail(instance, "a@x.com", "1.1.1.1");
    expect(blocked(() => instance.begin("a@x.com", "1.1.1.1")).status).toBe(429);
  });

  it("a success does not reset the address counter (a valid account cannot launder failures)", () => {
    const { instance } = limiter();
    for (let i = 0; i < 9; i += 1) fail(instance, `user${i}@x.com`, "1.1.1.1");
    instance.begin("mine@x.com", "1.1.1.1").succeeded();
    fail(instance, "other@x.com", "1.1.1.1");
    expect(blocked(() => instance.begin("next@x.com", "1.1.1.1")).status).toBe(429);
  });

  it("counts in-flight attempts, so concurrent requests cannot exceed the limit", () => {
    const { instance } = limiter();
    const inFlight = [instance.begin("a@x.com", "1.1.1.1"), instance.begin("a@x.com", "1.1.1.1"), instance.begin("a@x.com", "1.1.1.1")];
    expect(blocked(() => instance.begin("a@x.com", "1.1.1.1")).status).toBe(429);
    for (const attempt of inFlight) attempt.failed();
  });

  it("an abandoned attempt (server error) does not count", () => {
    const { instance } = limiter();
    for (let i = 0; i < 10; i += 1) instance.begin("a@x.com", "1.1.1.1").abandoned();
    expect(instance.size).toBe(0);
    expect(() => instance.begin("a@x.com", "1.1.1.1")).not.toThrow();
  });

  it("settling an attempt twice has no further effect", () => {
    const { instance } = limiter();
    const attempt = instance.begin("a@x.com", "1.1.1.1");
    attempt.failed();
    attempt.abandoned();
    attempt.succeeded();
    fail(instance, "a@x.com", "1.1.1.1");
    fail(instance, "a@x.com", "1.1.1.1");
    expect(blocked(() => instance.begin("a@x.com", "1.1.1.1")).status).toBe(429);
  });

  it("allows attempts again when the window ends, with a shrinking Retry-After meanwhile", () => {
    const { instance, advance } = limiter();
    for (let i = 0; i < 3; i += 1) fail(instance, "a@x.com", "1.1.1.1");
    advance(45_500);
    expect(blocked(() => instance.begin("a@x.com", "1.1.1.1")).headers).toEqual({ "Retry-After": "15" });
    advance(14_500);
    expect(() => instance.begin("a@x.com", "1.1.1.1")).not.toThrow();
  });

  it("bounds memory by forgetting the oldest counters", () => {
    const { instance } = limiter({ maxTrackedKeys: 30 });
    for (let i = 0; i < 100; i += 1) fail(instance, `u${i}@x.com`, `10.0.${i}.1`);
    expect(instance.size).toBeLessThanOrEqual(30);
  });

  it.each([0, -1, 1.5])("rejects a limit of %s", (value) => {
    expect(() => new LoginRateLimiter({ maxFailuresPerEmailAndIp: value, maxFailuresPerIp: 1, maxFailuresPerEmail: 1, windowMs: 1 })).toThrow(RangeError);
  });
});
