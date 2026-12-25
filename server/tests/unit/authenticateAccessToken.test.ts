import { randomUUID } from "node:crypto";
import jwt from "jsonwebtoken";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Prisma is mocked: these unit tests never touch a database.
const findUnique = vi.hoisted(() => vi.fn());
vi.mock("../../src/lib/prisma.js", () => ({ prisma: { user: { findUnique } } }));

import { env } from "../../src/config/env.js";
import { AppError } from "../../src/errors/AppError.js";
import { authenticateAccessToken } from "../../src/lib/authenticateAccessToken.js";
import { JWT_AUDIENCE, JWT_ISSUER, signAccessToken } from "../../src/lib/jwt.js";

const userId = randomUUID();
const dbUser = { id: userId, name: "Apurva", email: "apurva@example.com", role: "FAN" as const };
const INVALID_TOKEN_CHALLENGE = 'Bearer realm="krikbuzz-api", error="invalid_token"';

function craft(options: jwt.SignOptions, payload: object = {}): string {
  return jwt.sign(payload, env.JWT_SECRET, {
    algorithm: "HS256",
    issuer: JWT_ISSUER,
    audience: JWT_AUDIENCE,
    subject: userId,
    expiresIn: "1h",
    ...options,
  });
}

/** Asserts the existing generic 401 for an untrusted token or a missing user. */
async function expectInvalidToken(promise: Promise<unknown>): Promise<void> {
  const error = await promise.then(
    () => {
      throw new Error("expected authenticateAccessToken to reject");
    },
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(AppError);
  expect(error).toMatchObject({
    status: 401,
    code: "UNAUTHENTICATED",
    message: "Invalid or expired access token",
    headers: { "WWW-Authenticate": INVALID_TOKEN_CHALLENGE },
  });
}

beforeEach(() => {
  findUnique.mockReset();
  findUnique.mockResolvedValue(dbUser);
});

describe("authenticateAccessToken", () => {
  it("returns the user for a valid token of an existing user", async () => {
    await expect(authenticateAccessToken(signAccessToken(userId))).resolves.toEqual(dbUser);
  });

  it("looks the user up by the token subject, selecting exactly { id, name, email, role }", async () => {
    await authenticateAccessToken(signAccessToken(userId));
    expect(findUnique).toHaveBeenCalledTimes(1);
    expect(findUnique).toHaveBeenCalledWith({
      where: { id: userId },
      select: { id: true, name: true, email: true, role: true },
    });
  });

  it.each([
    ["malformed", "not-a-jwt"],
    ["empty", ""],
    ["signed with another secret", jwt.sign({}, "x".repeat(48), { algorithm: "HS256", issuer: JWT_ISSUER, audience: JWT_AUDIENCE, subject: userId, expiresIn: "1h" })],
    ["for another audience", craft({ audience: "someone-else" })],
    ["with a smuggled role claim", craft({}, { role: "ADMIN" })],
    ["using alg none", `${Buffer.from('{"alg":"none","typ":"JWT"}').toString("base64url")}.${Buffer.from(JSON.stringify({ sub: userId })).toString("base64url")}.`],
  ])("rejects an invalid token (%s) with the existing 401, without a database lookup", async (_label, token) => {
    await expectInvalidToken(authenticateAccessToken(token));
    expect(findUnique).not.toHaveBeenCalled();
  });

  it("rejects an expired token with the same 401, without a database lookup", async () => {
    const expired = craft({ expiresIn: -10 });
    await expectInvalidToken(authenticateAccessToken(expired));
    expect(findUnique).not.toHaveBeenCalled();
  });

  it("rejects a valid token whose user no longer exists with the same 401", async () => {
    findUnique.mockResolvedValue(null);
    await expectInvalidToken(authenticateAccessToken(signAccessToken(userId)));
    expect(findUnique).toHaveBeenCalledTimes(1);
  });

  it("takes the role from the database, never from the token", async () => {
    findUnique.mockResolvedValue({ ...dbUser, role: "ADMIN" });
    const user = await authenticateAccessToken(signAccessToken(userId));
    expect(user.role).toBe("ADMIN");
  });

  it("propagates database errors unchanged instead of reporting them as authentication failures", async () => {
    const dbError = new Error("connection to db-host.internal lost");
    findUnique.mockRejectedValue(dbError);
    await expect(authenticateAccessToken(signAccessToken(userId))).rejects.toBe(dbError);
  });
});
