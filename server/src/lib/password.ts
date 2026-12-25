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
 * Hash of a random, never-disclosed value at the configured cost. Computed
 * once on first use. Used so that a login for an unknown email performs the
 * same bcrypt work as a login with a wrong password.
 */
let dummyHash: Promise<string> | undefined;
function getDummyHash(): Promise<string> {
  dummyHash ??= bcrypt.hash(randomBytes(32).toString("hex"), env.BCRYPT_ROUNDS);
  return dummyHash;
}

/**
 * Constant-time comparison of a plain-text password against a bcrypt hash.
 *
 * Pass `null` when there is no stored hash (e.g. unknown email): the
 * password is then compared against a dummy hash, so the call takes about
 * as long as a real check, and the result is always `false`.
 */
export async function verifyPassword(
  plainText: string,
  passwordHash: string | null,
): Promise<boolean> {
  if (passwordHash === null) {
    await bcrypt.compare(plainText, await getDummyHash());
    return false;
  }
  return bcrypt.compare(plainText, passwordHash);
}
