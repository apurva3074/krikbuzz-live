import { randomUUID } from "node:crypto";
import bcrypt from "bcrypt";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Prisma is mocked: no database. bcrypt is real, spied to count operations.
const findUnique = vi.hoisted(() => vi.fn());
vi.mock("../../src/lib/prisma.js", () => ({ prisma: { user: { findUnique } } }));

import { AppError } from "../../src/errors/AppError.js";
import { hashPassword, initPasswordHashing } from "../../src/lib/password.js";
import { login } from "../../src/modules/auth/auth.service.js";

/**
 * Audit finding D1 at the service level: after startup initialisation, an
 * unknown-email login and a wrong-password login each perform exactly one
 * bcrypt comparison and no hashing, and fail identically.
 */
const PASSWORD = "StrongPassword123";
let storedUser: {
  id: string;
  name: string;
  email: string;
  role: "FAN";
  createdAt: Date;
  passwordHash: string;
};

beforeAll(async () => {
  await initPasswordHashing(); // what startServer does before listening
  storedUser = {
    id: randomUUID(),
    name: "Apurva",
    email: "apurva@example.com",
    role: "FAN",
    createdAt: new Date(),
    passwordHash: await hashPassword(PASSWORD),
  };
});

let hash: ReturnType<typeof vi.spyOn>;
let compare: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  findUnique.mockReset();
  hash = vi.spyOn(bcrypt, "hash");
  compare = vi.spyOn(bcrypt, "compare");
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function loginError(email: string, password: string): Promise<AppError> {
  try {
    await login({ email, password });
  } catch (error) {
    if (error instanceof AppError) return error;
    throw error;
  }
  throw new Error("expected login to fail");
}

describe("login bcrypt work after initialisation", () => {
  it("unknown email: one bcrypt.compare, no bcrypt.hash, 401 INVALID_CREDENTIALS", async () => {
    findUnique.mockResolvedValue(null);

    const error = await loginError("nobody@example.com", PASSWORD);

    expect(compare).toHaveBeenCalledTimes(1);
    expect(hash).not.toHaveBeenCalled();
    expect([error.status, error.code]).toEqual([401, "INVALID_CREDENTIALS"]);
  });

  it("first-ever unknown-email login is not more expensive than later ones", async () => {
    findUnique.mockResolvedValue(null);

    await loginError("first@example.com", PASSWORD);
    const firstCalls = { compare: compare.mock.calls.length, hash: hash.mock.calls.length };
    await loginError("second@example.com", PASSWORD);

    expect(firstCalls).toEqual({ compare: 1, hash: 0 });
    expect(compare).toHaveBeenCalledTimes(2);
    expect(hash).not.toHaveBeenCalled();
  });

  it("wrong password: one bcrypt.compare, no bcrypt.hash, 401 INVALID_CREDENTIALS", async () => {
    findUnique.mockResolvedValue(storedUser);

    const error = await loginError(storedUser.email, "WrongPassword123");

    expect(compare).toHaveBeenCalledTimes(1);
    expect(hash).not.toHaveBeenCalled();
    expect([error.status, error.code]).toEqual([401, "INVALID_CREDENTIALS"]);
  });

  it("unknown email and wrong password fail identically", async () => {
    findUnique.mockResolvedValueOnce(null);
    const unknown = await loginError("nobody@example.com", PASSWORD);
    findUnique.mockResolvedValueOnce(storedUser);
    const wrong = await loginError(storedUser.email, "WrongPassword123");

    expect({ status: unknown.status, code: unknown.code, message: unknown.message, details: unknown.details }).toEqual({
      status: wrong.status,
      code: wrong.code,
      message: wrong.message,
      details: wrong.details,
    });
  });

  it("repeated unknown-email logins reuse one dummy hash and never re-hash", async () => {
    findUnique.mockResolvedValue(null);

    for (let i = 0; i < 3; i++) await loginError(`ghost${i}@example.com`, PASSWORD);

    expect(hash).not.toHaveBeenCalled();
    expect(compare).toHaveBeenCalledTimes(3);
    expect(new Set(compare.mock.calls.map((call: unknown[]) => call[1])).size).toBe(1);
  });

  it("correct password still succeeds with one bcrypt.compare", async () => {
    findUnique.mockResolvedValue(storedUser);

    const result = await login({ email: storedUser.email, password: PASSWORD });

    expect(compare).toHaveBeenCalledTimes(1);
    expect(hash).not.toHaveBeenCalled();
    expect(result.user.id).toBe(storedUser.id);
    expect(result.user).not.toHaveProperty("passwordHash");
    expect(typeof result.token).toBe("string");
  });
});
