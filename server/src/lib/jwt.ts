import jwt, { type SignOptions, type VerifyOptions } from "jsonwebtoken";
import { z } from "zod";
import { env } from "../config/env.js";

/**
 * Access-token signing and verification (HS256 JWTs).
 *
 * A token carries only registered claims: `sub` (the user id), `iat`, `exp`,
 * `iss` and `aud`. No email, name, role, password or hash is ever embedded:
 * the role in particular is always read from the database when a token is
 * used, so role changes take effect immediately.
 */

export const JWT_ALGORITHM = "HS256";
export const JWT_ISSUER = "krikbuzz-api";
export const JWT_AUDIENCE = "krikbuzz-client";

/** Verified, shape-checked claims of an access token. */
export interface AccessTokenClaims {
  /** The user id. */
  sub: string;
  /** Issued-at, seconds since epoch. */
  iat: number;
  /** Expiry, seconds since epoch. */
  exp: number;
}

export type InvalidTokenReason = "expired" | "invalid";

/**
 * Raised for any token that must not be trusted. `reason` distinguishes
 * expiry (useful for clients to re-authenticate) from everything else;
 * the message is generic and safe to expose.
 */
export class InvalidTokenError extends Error {
  readonly reason: InvalidTokenReason;

  constructor(reason: InvalidTokenReason) {
    super(reason === "expired" ? "Access token has expired" : "Access token is invalid");
    this.name = "InvalidTokenError";
    this.reason = reason;
  }
}

/**
 * Exactly the claims this service issues; anything else (extra claims such
 * as a smuggled `role`, a non-uuid subject, missing exp) is rejected.
 */
const claimsSchema = z.strictObject({
  sub: z.uuid(),
  iat: z.number().int().nonnegative(),
  exp: z.number().int().positive(),
  iss: z.literal(JWT_ISSUER),
  aud: z.literal(JWT_AUDIENCE),
});

/** env.JWT_EXPIRES_IN is validated as e.g. "15m" | "1h" | "7d", which `ms` accepts. */
const expiresIn = env.JWT_EXPIRES_IN as NonNullable<SignOptions["expiresIn"]>;

const signOptions: SignOptions = {
  algorithm: JWT_ALGORITHM,
  issuer: JWT_ISSUER,
  audience: JWT_AUDIENCE,
  expiresIn,
};

const verifyOptions: VerifyOptions & { complete?: false } = {
  algorithms: [JWT_ALGORITHM], // pins HS256: rejects "none", HS512, RS256, ...
  issuer: JWT_ISSUER,
  audience: JWT_AUDIENCE,
  maxAge: expiresIn, // also caps token age by iat, even if exp were far in the future
};

/** Signs an access token for `userId`. The id is the only data embedded. */
export function signAccessToken(userId: string): string {
  if (!z.uuid().safeParse(userId).success) {
    throw new TypeError("signAccessToken requires a user id (uuid)");
  }
  return jwt.sign({}, env.JWT_SECRET, { ...signOptions, subject: userId });
}

/**
 * Verifies signature, algorithm, issuer, audience, expiry and claim shape.
 * Throws InvalidTokenError for any token that is not fully valid.
 */
export function verifyAccessToken(token: string): AccessTokenClaims {
  let decoded: unknown;
  try {
    decoded = jwt.verify(token, env.JWT_SECRET, verifyOptions);
  } catch (error) {
    if (error instanceof jwt.TokenExpiredError) throw new InvalidTokenError("expired");
    throw new InvalidTokenError("invalid");
  }

  const claims = claimsSchema.safeParse(decoded);
  if (!claims.success) throw new InvalidTokenError("invalid");

  const { sub, iat, exp } = claims.data;
  return { sub, iat, exp };
}
