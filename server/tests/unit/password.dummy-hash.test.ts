import bcrypt from "bcrypt";
import { afterEach, describe, expect, it, vi } from "vitest";
import { env } from "../../src/config/env.js";

/**
 * Audit finding D1: the login dummy hash is created once at startup, never
 * on the request path. Each test loads a FRESH copy of lib/password.ts
 * (module state reset) and counts real bcrypt calls via spies.
 *
 * Hash values are only compared via booleans / set sizes, so a failing
 * assertion can never print one.
 */
async function freshPasswordModule() {
  vi.resetModules();
  const hash = vi.spyOn(bcrypt, "hash");
  const compare = vi.spyOn(bcrypt, "compare");
  const password = await import("../../src/lib/password.js");
  return { hash, compare, password };
}

const BCRYPT_HASH = /^\$2b\$\d{2}\$[./A-Za-z0-9]{53}$/;

afterEach(() => {
  vi.restoreAllMocks();
});

describe("initPasswordHashing", () => {
  it("creates the dummy hash with one bcrypt.hash call at the configured cost", async () => {
    const { hash, compare, password } = await freshPasswordModule();

    await password.initPasswordHashing();

    expect(hash).toHaveBeenCalledTimes(1);
    expect(hash.mock.calls[0]![1]).toBe(env.BCRYPT_ROUNDS);
    expect(compare).not.toHaveBeenCalled();
  });

  it("is idempotent, including concurrent calls: still one bcrypt.hash", async () => {
    const { hash, password } = await freshPasswordModule();

    await Promise.all([password.initPasswordHashing(), password.initPasswordHashing()]);
    await password.initPasswordHashing();

    expect(hash).toHaveBeenCalledTimes(1);
  });

  it("propagates a failure, stays uninitialised, and can be retried", async () => {
    const { hash, password } = await freshPasswordModule();
    (hash as unknown as { mockRejectedValueOnce(e: Error): void }).mockRejectedValueOnce(
      new Error("bcrypt failure"),
    );

    await expect(password.initPasswordHashing()).rejects.toThrow("bcrypt failure");
    await expect(password.verifyPassword("x", null)).rejects.toThrow(/not initialised/);

    await password.initPasswordHashing(); // retry succeeds
    expect(hash).toHaveBeenCalledTimes(2);
    expect(await password.verifyPassword("x", null)).toBe(false);
  });

  it("does not expose the dummy hash: only the three functions are exported", async () => {
    const { password } = await freshPasswordModule();
    await password.initPasswordHashing();

    expect(Object.keys(password).sort()).toEqual(["hashPassword", "initPasswordHashing", "verifyPassword"]);
  });
});

describe("verifyPassword with the dummy hash", () => {
  it("fails closed before initialisation: throws, performs no bcrypt work", async () => {
    const { hash, compare, password } = await freshPasswordModule();

    await expect(password.verifyPassword("StrongPassword123", null)).rejects.toThrow(
      /not initialised/,
    );
    expect(hash).not.toHaveBeenCalled();
    expect(compare).not.toHaveBeenCalled();
  });

  it("unknown user after initialisation: exactly one bcrypt.compare, no bcrypt.hash", async () => {
    const { hash, compare, password } = await freshPasswordModule();
    await password.initPasswordHashing();
    hash.mockClear();

    expect(await password.verifyPassword("StrongPassword123", null)).toBe(false);

    expect(compare).toHaveBeenCalledTimes(1);
    expect(hash).not.toHaveBeenCalled();
  });

  it("wrong password for a real hash: exactly one bcrypt.compare, no bcrypt.hash", async () => {
    const { hash, compare, password } = await freshPasswordModule();
    const realHash = await password.hashPassword("StrongPassword123");
    hash.mockClear();

    expect(await password.verifyPassword("WrongPassword123", realHash)).toBe(false);

    expect(compare).toHaveBeenCalledTimes(1);
    expect(hash).not.toHaveBeenCalled();
  });

  it("reuses the same dummy hash for every unknown-user check", async () => {
    const { hash, compare, password } = await freshPasswordModule();
    await password.initPasswordHashing();
    hash.mockClear();

    for (const attempt of ["first-guess", "second-guess", "third-guess"]) {
      expect(await password.verifyPassword(attempt, null)).toBe(false);
    }

    expect(hash).not.toHaveBeenCalled();
    expect(compare).toHaveBeenCalledTimes(3);
    const hashesUsed = new Set(compare.mock.calls.map((call) => call[1]));
    expect(hashesUsed.size).toBe(1);
    expect(BCRYPT_HASH.test(String([...hashesUsed][0]))).toBe(true);
  });

  it("still returns false even when the supplied password is arbitrary", async () => {
    const { password } = await freshPasswordModule();
    await password.initPasswordHashing();

    for (const attempt of ["", " ", "é".repeat(36)]) {
      expect(await password.verifyPassword(attempt, null)).toBe(false);
    }
  });
});
