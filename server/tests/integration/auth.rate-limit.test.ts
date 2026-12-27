import request from "supertest";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../../src/app.js";
import { LoginRateLimiter } from "../../src/modules/auth/auth.rate-limit.js";
import { prisma, resetDatabase } from "../support/db.js";

/**
 * Failed-login rate limiting (and the absence of a signup limit) against the
 * dedicated TEST database (guarded).
 */
vi.setConfig({ testTimeout: 60_000 });

const SIGNUP = "/api/auth/signup";
const LOGIN = "/api/auth/login";
const account = { name: "Apurva", email: "apurva@example.com", password: "StrongPassword123" };
const wrong = { email: account.email, password: "WrongPassword123" };

/** One app per test: a fresh limiter (small limits); one trusted proxy, so X-Forwarded-For names the client. */
function appWith(limits: Partial<ConstructorParameters<typeof LoginRateLimiter>[0]> = {}) {
  return createApp({
    trustedProxyHops: 1,
    loginRateLimiter: new LoginRateLimiter({
      maxFailuresPerEmailAndIp: 3,
      maxFailuresPerIp: 6,
      maxFailuresPerEmail: 8,
      windowMs: 60_000,
      ...limits,
    }),
  });
}

const login = (app: ReturnType<typeof createApp>, body: object, ip = "203.0.113.10") =>
  request(app).post(LOGIN).set("X-Forwarded-For", ip).send(body);

beforeEach(async () => {
  await resetDatabase();
  await request(createApp()).post(SIGNUP).send(account).expect(201);
});

afterAll(async () => {
  await resetDatabase();
  await prisma.$disconnect();
});

describe("POST /api/auth/login — failed-attempt limits", () => {
  it("answers 429 TOO_MANY_REQUESTS with Retry-After once email + address reach the limit, even for the right password", async () => {
    const app = appWith();
    for (let i = 0; i < 3; i += 1) expect((await login(app, wrong)).status).toBe(401);

    const refused = await login(app, account);
    expect(refused.status).toBe(429);
    expect(refused.body).toEqual({ error: { code: "TOO_MANY_REQUESTS", message: "Too many failed login attempts. Try again later." } });
    expect(Number(refused.headers["retry-after"])).toBeGreaterThan(0);
    expect(refused.body).not.toHaveProperty("token");
  });

  it("does not reveal whether the email exists: unknown emails are limited identically", async () => {
    const app = appWith();
    for (let i = 0; i < 3; i += 1) await login(app, wrong);
    for (let i = 0; i < 3; i += 1) await login(app, { email: "nobody@example.com", password: "WrongPassword123" });

    const known = await login(app, wrong);
    const unknown = await login(app, { email: "nobody@example.com", password: "WrongPassword123" });
    expect(unknown.status).toBe(429);
    expect(unknown.text).toBe(known.text);
    expect(Object.keys(unknown.headers).sort()).toEqual(Object.keys(known.headers).sort());
    // Each window started at its own first failure, so the values may differ by a second.
    expect(Math.abs(Number(unknown.headers["retry-after"]) - Number(known.headers["retry-after"]))).toBeLessThanOrEqual(2);
  });

  it("limits each client address separately (the proxy-reported address is used)", async () => {
    const app = appWith();
    for (let i = 0; i < 3; i += 1) await login(app, wrong, "203.0.113.10");
    expect((await login(app, wrong, "203.0.113.10")).status).toBe(429);
    const other = await login(app, account, "198.51.100.7");
    expect(other.status).toBe(200);
    expect(other.body.token).toEqual(expect.any(String));
  });

  it("limits one address trying many emails", async () => {
    const app = appWith();
    for (let i = 0; i < 6; i += 1) await login(app, { email: `user${i}@example.com`, password: "WrongPassword123" });
    expect((await login(app, account)).status).toBe(429);
    expect((await login(app, account, "198.51.100.7")).status).toBe(200);
  });

  it("limits one email tried from many addresses", async () => {
    const app = appWith();
    for (let i = 0; i < 8; i += 1) await login(app, wrong, `192.0.2.${i + 1}`);
    expect((await login(app, account, "192.0.2.200")).status).toBe(429);
  });

  it("a successful login clears the email + address counter", async () => {
    const app = appWith();
    for (let i = 0; i < 2; i += 1) expect((await login(app, wrong)).status).toBe(401);
    expect((await login(app, account)).status).toBe(200);
    for (let i = 0; i < 3; i += 1) expect((await login(app, wrong)).status).toBe(401);
    expect((await login(app, wrong)).status).toBe(429);
  });

  it("validation errors are not counted as failed logins", async () => {
    const app = appWith();
    for (let i = 0; i < 10; i += 1) expect((await login(app, { email: "not-an-email", password: "x" })).status).toBe(400);
    expect((await login(app, account)).status).toBe(200);
  });

  it("concurrent wrong passwords cannot exceed the limit", async () => {
    const app = appWith();
    const results = await Promise.all(Array.from({ length: 8 }, () => login(app, wrong)));
    const statuses = results.map((r) => r.status);
    expect(statuses.filter((s) => s === 401)).toHaveLength(3);
    expect(statuses.filter((s) => s === 429)).toHaveLength(5);
  });
});

describe("POST /api/auth/signup — no restrictive per-address limit", () => {
  it("accepts many signups from one address in a row", async () => {
    const app = appWith();
    for (let i = 0; i < 25; i += 1) {
      const res = await request(app)
        .post(SIGNUP)
        .set("X-Forwarded-For", "203.0.113.10")
        .send({ name: `Fan ${i}`, email: `fan${i}@example.com`, password: "StrongPassword123" });
      expect(res.status).toBe(201);
    }
  });
});
