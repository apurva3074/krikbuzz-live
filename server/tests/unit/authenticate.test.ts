import { randomUUID } from "node:crypto";
import express, { type Request, type Response } from "express";
import jwt from "jsonwebtoken";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Prisma is mocked: these unit tests never touch a database.
const findUnique = vi.hoisted(() => vi.fn());
vi.mock("../../src/lib/prisma.js", () => ({ prisma: { user: { findUnique } } }));

import { env } from "../../src/config/env.js";
import { AppError } from "../../src/errors/AppError.js";
import { JWT_AUDIENCE, JWT_ISSUER, signAccessToken } from "../../src/lib/jwt.js";
import {
  authenticate,
  extractBearerToken,
  requireAuthUser,
} from "../../src/middleware/authenticate.js";
import { errorHandler } from "../../src/middleware/errorHandler.js";

const userId = randomUUID();
const dbUser = { id: userId, name: "Apurva", email: "apurva@example.com", role: "FAN" as const };

const MISSING = { error: { code: "UNAUTHENTICATED", message: "Authentication required" } };
const INVALID = { error: { code: "UNAUTHENTICATED", message: "Invalid or expired access token" } };

/** Minimal app: one protected route echoing req.user, plus the real error handler. */
function buildApp() {
  const app = express();
  app.get("/protected", authenticate, (req, res) => {
    res.status(200).json({ user: requireAuthUser(req) });
  });
  app.use(errorHandler);
  return app;
}
const app = buildApp();

/** Crafts a token; an option passed as `undefined` is omitted (jsonwebtoken rejects it). */
function craft(options: jwt.SignOptions, payload: object = {}, key = env.JWT_SECRET): string {
  const merged: jwt.SignOptions = {
    algorithm: "HS256",
    issuer: JWT_ISSUER,
    audience: JWT_AUDIENCE,
    expiresIn: "1h",
    ...options,
  };
  const defined = Object.fromEntries(
    Object.entries(merged).filter(([, value]) => value !== undefined),
  ) as jwt.SignOptions;
  return jwt.sign(payload, key, defined);
}

beforeEach(() => {
  findUnique.mockReset();
  findUnique.mockResolvedValue(dbUser);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("extractBearerToken", () => {
  it.each([
    ["Bearer abc.def.ghi", "abc.def.ghi"],
    ["bearer abc.def.ghi", "abc.def.ghi"],
    ["BEARER abc", "abc"],
  ])("accepts %j", (header, token) => {
    expect(extractBearerToken(header)).toBe(token);
  });

  it.each([
    ["undefined", undefined],
    ["empty", ""],
    ["scheme only", "Bearer"],
    ["scheme and space", "Bearer "],
    ["Basic scheme", "Basic dXNlcjpwYXNz"],
    ["token without scheme", "abc.def.ghi"],
    ["two spaces", "Bearer  abc"],
    ["two tokens", "Bearer abc def"],
    ["Bearer prefix not a word", "Bearerabc"],
  ])("rejects %s", (_label, header) => {
    expect(extractBearerToken(header)).toBeNull();
  });
});

describe("authenticate — rejection (401)", () => {
  it("missing Authorization header", async () => {
    const res = await request(app).get("/protected");
    expect(res.status).toBe(401);
    expect(res.body).toEqual(MISSING);
    expect(res.headers["www-authenticate"]).toBe('Bearer realm="krikbuzz-api"');
    expect(findUnique).not.toHaveBeenCalled();
  });

  it.each([
    ["Basic scheme", "Basic dXNlcjpwYXNz"],
    ["Token scheme", `Token ${signAccessToken(userId)}`],
    ["no scheme", signAccessToken(userId)],
  ])("incorrect authorization scheme: %s", async (_label, header) => {
    const res = await request(app).get("/protected").set("Authorization", header);
    expect(res.status).toBe(401);
    expect(res.body).toEqual(MISSING);
    expect(findUnique).not.toHaveBeenCalled();
  });

  it.each([
    ["Bearer", "Bearer"],
    ["Bearer + space", "Bearer "],
  ])("empty Bearer token: %j", async (_label, header) => {
    const res = await request(app).get("/protected").set("Authorization", header);
    expect(res.status).toBe(401);
    expect(res.body).toEqual(MISSING);
    expect(findUnique).not.toHaveBeenCalled();
  });

  it.each([
    ["random text", "not-a-jwt"],
    ["junk segments", "a.b.c"],
    ["alg none", `${Buffer.from('{"alg":"none","typ":"JWT"}').toString("base64url")}.${Buffer.from(JSON.stringify({ sub: userId })).toString("base64url")}.`],
  ])("invalid JWT: %s", async (_label, token) => {
    const res = await request(app).get("/protected").set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(401);
    expect(res.body).toEqual(INVALID);
    expect(res.headers["www-authenticate"]).toBe('Bearer realm="krikbuzz-api", error="invalid_token"');
    expect(findUnique).not.toHaveBeenCalled();
  });

  it("expired JWT", async () => {
    const past = Math.floor(Date.now() / 1000) - 7200;
    const token = craft({ subject: userId, expiresIn: undefined }, { iat: past, exp: past + 3600 });
    const res = await request(app).get("/protected").set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(401);
    expect(res.body).toEqual(INVALID);
    expect(findUnique).not.toHaveBeenCalled();
  });

  it("invalid JWT signature (tampered / wrong secret)", async () => {
    const [h, p, s] = signAccessToken(userId).split(".");
    const i = Math.floor(s!.length / 2);
    const tampered = `${h}.${p}.${s!.slice(0, i)}${s![i] === "A" ? "B" : "A"}${s!.slice(i + 1)}`;
    const wrongSecret = craft({ subject: userId }, {}, "some-other-secret-that-is-long-enough-123");

    for (const token of [tampered, wrongSecret]) {
      const res = await request(app).get("/protected").set("Authorization", `Bearer ${token}`);
      expect(res.status).toBe(401);
      expect(res.body).toEqual(INVALID);
    }
    expect(findUnique).not.toHaveBeenCalled();
  });

  it.each([
    ["non-uuid subject", { subject: "admin" }],
    ["missing subject", {}],
  ])("invalid token subject: %s", async (_label, options) => {
    const token = craft(options);
    const res = await request(app).get("/protected").set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(401);
    expect(res.body).toEqual(INVALID);
    expect(findUnique).not.toHaveBeenCalled();
  });

  it("valid token whose user no longer exists", async () => {
    findUnique.mockResolvedValue(null);
    const res = await request(app)
      .get("/protected")
      .set("Authorization", `Bearer ${signAccessToken(userId)}`);
    expect(res.status).toBe(401);
    expect(res.body).toEqual(INVALID);
  });

  it("gives every token failure the identical, generic body (no verification internals)", async () => {
    const past = Math.floor(Date.now() / 1000) - 7200;
    const tokens = [
      "garbage",
      craft({ subject: userId, expiresIn: undefined }, { iat: past, exp: past + 3600 }),
      craft({ subject: userId }, {}, "some-other-secret-that-is-long-enough-123"),
      craft({ subject: userId, algorithm: "HS512" }),
    ];
    for (const token of tokens) {
      const res = await request(app).get("/protected").set("Authorization", `Bearer ${token}`);
      expect(res.body).toEqual(INVALID);
      expect(res.text).not.toMatch(/jwt|signature|expired at|malformed|algorithm/i);
    }
  });
});

describe("authenticate — success", () => {
  it("calls next() exactly once, with no error, after setting req.user", async () => {
    const req = { headers: { authorization: `Bearer ${signAccessToken(userId)}` } } as Request;
    const res = { set: vi.fn() } as unknown as Response;
    const next = vi.fn();

    await authenticate(req, res, next);

    expect(next).toHaveBeenCalledTimes(1);
    expect(next).toHaveBeenCalledWith();
    expect(req.user).toEqual(dbUser);
  });

  it("does not call next() when authentication fails", async () => {
    const req = { headers: {} } as Request;
    const res = { set: vi.fn() } as unknown as Response;
    const next = vi.fn();

    await expect(authenticate(req, res, next)).rejects.toBeInstanceOf(AppError);
    expect(next).not.toHaveBeenCalled();
    expect(req.user).toBeUndefined();
  });

  it("loads the user by the token subject, selecting exactly { id, name, email, role }", async () => {
    await request(app).get("/protected").set("Authorization", `Bearer ${signAccessToken(userId)}`).expect(200);

    expect(findUnique).toHaveBeenCalledTimes(1);
    expect(findUnique).toHaveBeenCalledWith({
      where: { id: userId },
      select: { id: true, name: true, email: true, role: true },
    });
  });

  it("attaches only the database fields to req.user", async () => {
    const res = await request(app)
      .get("/protected")
      .set("Authorization", `Bearer ${signAccessToken(userId)}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ user: dbUser });
    expect(res.text).not.toContain("passwordHash");
  });

  it("uses the role from the database, not from anything the client sends", async () => {
    findUnique.mockResolvedValue({ ...dbUser, role: "ADMIN" });
    const res = await request(app)
      .get("/protected")
      .set("Authorization", `Bearer ${signAccessToken(userId)}`)
      .set("X-User-Id", randomUUID())
      .set("X-User-Role", "FAN");

    expect(res.body.user.role).toBe("ADMIN");
    expect(res.body.user.id).toBe(userId);
    expect(findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { id: userId } }));
  });
});

describe("authenticate — database failure", () => {
  it("returns 500 INTERNAL_ERROR (not 401, not success) without leaking the error", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    findUnique.mockRejectedValue(new Error("connection to db-host.internal lost"));

    const res = await request(app)
      .get("/protected")
      .set("Authorization", `Bearer ${signAccessToken(userId)}`);

    expect(res.status).toBe(500);
    expect(res.body).toEqual({
      error: { code: "INTERNAL_ERROR", message: "An unexpected error occurred" },
    });
    expect(res.text).not.toContain("db-host");
    expect(consoleError).toHaveBeenCalled();
  });

  it("propagates the failure and never calls next()", async () => {
    findUnique.mockRejectedValue(new Error("db down"));
    const req = { headers: { authorization: `Bearer ${signAccessToken(userId)}` } } as Request;
    const next = vi.fn();

    await expect(authenticate(req, { set: vi.fn() } as unknown as Response, next)).rejects.toThrow("db down");
    expect(next).not.toHaveBeenCalled();
    expect(req.user).toBeUndefined();
  });
});

describe("requireAuthUser", () => {
  it("throws (→ 500) when used on a route without authenticate", () => {
    expect(() => requireAuthUser({} as Request)).toThrow(/without the authenticate middleware/);
  });
});
