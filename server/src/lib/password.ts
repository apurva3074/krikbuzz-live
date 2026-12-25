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

/** Constant-time comparison of a plain-text password against a bcrypt hash. */
export function verifyPassword(plainText: string, passwordHash: string): Promise<boolean> {
  return bcrypt.compare(plainText, passwordHash);
}
