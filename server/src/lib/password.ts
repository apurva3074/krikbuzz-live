import { randomBytes } from "node:crypto";
import bcrypt from "bcrypt";
import { env } from "../config/env.js";

/**
 * Password hashing with bcrypt. A unique salt is generated per hash and
 * embedded in it; the cost factor comes from the validated BCRYPT_ROUNDS.
 *
 * bcrypt only uses the first 72 bytes of its input. Callers must reject
 * longer passwords at validation time (see PASSWORD_MAX_BYTES in
 * modules/auth/auth.schemas.ts) rather than let them be silently truncated.
 */
export function hashPassword(plainText: string): Promise<string> {
  return bcrypt.hash(plainText, env.BCRYPT_ROUNDS);
}

/**
 * Hash of a random, never-disclosed value at the configured cost. Module
 * private: never exported, returned or logged. Used so that a login for an
 * unknown email performs exactly one bcrypt comparison, like a login with a
 * wrong password.
 */
let dummyHash: string | undefined;
let dummyHashReady: Promise<void> | undefined;

/**
 * Computes the dummy hash once. Must be awaited during startup, before the
 * HTTP server accepts requests (see startServer.ts), so no login request ever
 * pays for generating it.
 *
 * Idempotent: repeated and concurrent calls share one computation. If it
 * fails, the rejection propagates (startup aborts) and a later call retries.
 */
export function initPasswordHashing(): Promise<void> {
  dummyHashReady ??= bcrypt.hash(randomBytes(32).toString("hex"), env.BCRYPT_ROUNDS).then(
    (hash) => {
      dummyHash = hash;
    },
    (error: unknown) => {
      dummyHashReady = undefined;
      throw error;
    },
  );
  return dummyHashReady;
}

/**
 * Constant-time comparison of a plain-text password against a bcrypt hash.
 *
 * Pass `null` when there is no stored hash (e.g. unknown email): the
 * password is then compared against the dummy hash, so the call costs one
 * bcrypt comparison like a real check, and the result is always `false`.
 *
 * Fails closed: if initPasswordHashing() has not completed, this throws
 * (→ 500) rather than generating the dummy hash on the request path.
 */
export async function verifyPassword(
  plainText: string,
  passwordHash: string | null,
): Promise<boolean> {
  if (passwordHash === null) {
    if (dummyHash === undefined) {
      throw new Error("Password hashing is not initialised: await initPasswordHashing() at startup");
    }
    await bcrypt.compare(plainText, dummyHash);
    return false;
  }
  return bcrypt.compare(plainText, passwordHash);
}
