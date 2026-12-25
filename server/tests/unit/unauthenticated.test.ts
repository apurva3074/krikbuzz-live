import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { AppError } from "../../src/errors/AppError.js";
import { unauthenticatedError } from "../../src/errors/unauthenticated.js";
import { errorHandler } from "../../src/middleware/errorHandler.js";

/** Audit finding D2: one shared source for 401 UNAUTHENTICATED responses. */

const MISSING_CHALLENGE = 'Bearer realm="krikbuzz-api"';
const INVALID_CHALLENGE = 'Bearer realm="krikbuzz-api", error="invalid_token"';

/** A route that throws the given error, behind the real error handler. */
function appThrowing(error: unknown) {
  const app = express();
  app.get("/x", () => {
    throw error;
  });
  app.use(errorHandler);
  return app;
}

describe("unauthenticatedError", () => {
  it("missing_token: 401 UNAUTHENTICATED, 'Authentication required', plain Bearer challenge", () => {
    const error = unauthenticatedError("missing_token");

    expect(error).toBeInstanceOf(AppError);
    expect([error.status, error.code, error.message]).toEqual([401, "UNAUTHENTICATED", "Authentication required"]);
    expect(error.details).toBeUndefined();
    expect(error.headers).toEqual({ "WWW-Authenticate": MISSING_CHALLENGE });
  });

  it("invalid_token: 401 UNAUTHENTICATED, generic message, invalid_token challenge", () => {
    const error = unauthenticatedError("invalid_token");

    expect([error.status, error.code, error.message]).toEqual([
      401,
      "UNAUTHENTICATED",
      "Invalid or expired access token",
    ]);
    expect(error.headers).toEqual({ "WWW-Authenticate": INVALID_CHALLENGE });
  });

  it("returns a new error each call (no shared mutable instance)", () => {
    expect(unauthenticatedError("invalid_token")).not.toBe(unauthenticatedError("invalid_token"));
  });
});

describe("errorHandler applies AppError headers", () => {
  it.each([
    ["missing_token", MISSING_CHALLENGE, "Authentication required"],
    ["invalid_token", INVALID_CHALLENGE, "Invalid or expired access token"],
  ] as const)("%s → 401 with the standard body and WWW-Authenticate", async (reason, challenge, message) => {
    const res = await request(appThrowing(unauthenticatedError(reason))).get("/x");

    expect(res.status).toBe(401);
    expect(res.headers["www-authenticate"]).toBe(challenge);
    expect(res.body).toEqual({ error: { code: "UNAUTHENTICATED", message } });
  });

  it("errors without headers (e.g. 403 FORBIDDEN) send no WWW-Authenticate", async () => {
    const forbidden = new AppError(403, "FORBIDDEN", "You do not have permission to perform this action");
    const res = await request(appThrowing(forbidden)).get("/x");

    expect(res.status).toBe(403);
    expect(res.headers["www-authenticate"]).toBeUndefined();
  });

  it("non-AppError failures stay 500 without WWW-Authenticate", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await request(appThrowing(new Error("db down"))).get("/x");
    consoleError.mockRestore();

    expect(res.status).toBe(500);
    expect(res.headers["www-authenticate"]).toBeUndefined();
    expect(res.body.error.code).toBe("INTERNAL_ERROR");
  });
});
