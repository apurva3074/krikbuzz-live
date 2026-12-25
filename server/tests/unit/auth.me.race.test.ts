import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Prisma is mocked so the race can be produced deterministically:
// call 1 = authenticate's lookup, call 2 = getCurrentUser()'s lookup.
const findUnique = vi.hoisted(() => vi.fn());
vi.mock("../../src/lib/prisma.js", () => ({ prisma: { user: { findUnique } } }));

import { createApp } from "../../src/app.js";
import { AppError } from "../../src/errors/AppError.js";
import { signAccessToken } from "../../src/lib/jwt.js";
import { getCurrentUser } from "../../src/modules/auth/auth.service.js";

/**
 * Audit finding D2: a user deleted between the authenticate middleware's
 * lookup and the /api/auth/me service lookup gets exactly the same 401 as a
 * token whose user is already gone at authentication time.
 */
const app = createApp();
const userId = randomUUID();
const email = "apurva@example.com";
const authUser = { id: userId, name: "Apurva", email, role: "FAN" as const };
const publicUser = { ...authUser, createdAt: new Date("2026-12-25T00:00:00.000Z") };

const INVALID = { error: { code: "UNAUTHENTICATED", message: "Invalid or expired access token" } };
const INVALID_CHALLENGE = 'Bearer realm="krikbuzz-api", error="invalid_token"';

const getMe = () => request(app).get("/api/auth/me").set("Authorization", `Bearer ${signAccessToken(userId)}`);

beforeEach(() => {
  findUnique.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("GET /api/auth/me — user deleted between authenticate and the /me lookup", () => {
  it("returns the standardised 401 body and WWW-Authenticate header", async () => {
    findUnique.mockResolvedValueOnce(authUser).mockResolvedValueOnce(null);

    const res = await getMe();

    expect(findUnique).toHaveBeenCalledTimes(2); // both lookups really ran
    expect(res.status).toBe(401);
    expect(res.body).toEqual(INVALID);
    expect(res.headers["www-authenticate"]).toBe(INVALID_CHALLENGE);
  });

  it("is indistinguishable from a user already gone at authentication time", async () => {
    findUnique.mockResolvedValueOnce(authUser).mockResolvedValueOnce(null);
    const race = await getMe();

    findUnique.mockReset();
    findUnique.mockResolvedValueOnce(null);
    const goneAtAuth = await getMe();

    expect(goneAtAuth.status).toBe(race.status);
    expect(goneAtAuth.text).toBe(race.text);
    expect(goneAtAuth.headers["www-authenticate"]).toBe(race.headers["www-authenticate"]);
    expect(goneAtAuth.headers["content-type"]).toBe(race.headers["content-type"]);
  });

  it("exposes no user information", async () => {
    findUnique.mockResolvedValueOnce(authUser).mockResolvedValueOnce(null);

    const res = await getMe();

    expect(res.text).not.toContain(userId);
    expect(res.text).not.toContain(email);
    expect(res.text).not.toContain("Apurva");
    expect(res.text).not.toMatch(/password/i);
  });
});

describe("GET /api/auth/me — database errors stay 500 (never 401)", () => {
  it("failure in the /me lookup → 500 INTERNAL_ERROR, no WWW-Authenticate", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    findUnique.mockResolvedValueOnce(authUser).mockRejectedValueOnce(new Error("connection lost"));

    const res = await getMe();

    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: { code: "INTERNAL_ERROR", message: "An unexpected error occurred" } });
    expect(res.headers["www-authenticate"]).toBeUndefined();
  });

  it("failure in the authenticate lookup → 500 INTERNAL_ERROR, no WWW-Authenticate", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    findUnique.mockRejectedValueOnce(new Error("connection lost"));

    const res = await getMe();

    expect(res.status).toBe(500);
    expect(res.headers["www-authenticate"]).toBeUndefined();
  });
});

describe("GET /api/auth/me — success unchanged", () => {
  it("returns 200 { user } with exactly the public fields and no WWW-Authenticate", async () => {
    findUnique.mockResolvedValueOnce(authUser).mockResolvedValueOnce(publicUser);

    const res = await getMe();

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ user: { ...authUser, createdAt: publicUser.createdAt.toISOString() } });
    expect(res.headers["www-authenticate"]).toBeUndefined();
  });
});

describe("getCurrentUser (service)", () => {
  it("throws the shared invalid_token error when the user is gone", async () => {
    findUnique.mockResolvedValueOnce(null);

    const error = await getCurrentUser(userId).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(AppError);
    expect(error).toMatchObject({
      status: 401,
      code: "UNAUTHENTICATED",
      message: "Invalid or expired access token",
      headers: { "WWW-Authenticate": INVALID_CHALLENGE },
    });
  });

  it("propagates database errors unchanged (not converted to 401)", async () => {
    const dbError = new Error("connection lost");
    findUnique.mockRejectedValueOnce(dbError);

    await expect(getCurrentUser(userId)).rejects.toBe(dbError);
  });
});
