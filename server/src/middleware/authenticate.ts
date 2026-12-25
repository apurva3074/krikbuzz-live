import type { Request, RequestHandler, Response } from "express";
import { AppError } from "../errors/AppError.js";
import { InvalidTokenError, verifyAccessToken } from "../lib/jwt.js";
import { prisma } from "../lib/prisma.js";
import type { AuthUser } from "../modules/auth/auth.types.js";

/** Fields loaded into req.user. passwordHash is never selected. */
const authUserSelect = {
  id: true,
  name: true,
  email: true,
  role: true,
} as const;

/**
 * `Authorization: Bearer <token>`. The scheme is case-insensitive
 * (RFC 7235); exactly one space and a single non-empty token are required.
 */
const BEARER_PATTERN = /^Bearer ([^\s]+)$/i;

export function extractBearerToken(header: string | undefined): string | null {
  if (typeof header !== "string") return null;
  const match = BEARER_PATTERN.exec(header);
  return match?.[1] ?? null;
}

/**
 * Responds 401 UNAUTHENTICATED. The body is deliberately generic and the
 * same for every token problem (malformed, tampered, expired, wrong secret,
 * deleted user), so clients learn nothing about verification internals.
 * The WWW-Authenticate header follows RFC 6750.
 */
function unauthenticated(res: Response, invalidToken: boolean): AppError {
  res.set(
    "WWW-Authenticate",
    invalidToken ? 'Bearer realm="krikbuzz-api", error="invalid_token"' : 'Bearer realm="krikbuzz-api"',
  );
  return new AppError(
    401,
    "UNAUTHENTICATED",
    invalidToken ? "Invalid or expired access token" : "Authentication required",
  );
}

/**
 * Authenticates the request from its Bearer access token.
 *
 * 1. Requires `Authorization: Bearer <token>`           → else 401
 * 2. Verifies the token with verifyAccessToken()        → else 401
 * 3. Loads the user by the token's `sub` from the DB    → 401 if gone
 *    (passwordHash never selected; role is the CURRENT database value,
 *    never taken from the token or from anything the client sends)
 * 4. Sets req.user and calls next()
 *
 * Database errors are not swallowed: they propagate to the error handler
 * as 500 INTERNAL_ERROR, and next() is never called without a user.
 */
export const authenticate: RequestHandler = async (req, res, next) => {
  const token = extractBearerToken(req.headers.authorization);
  if (token === null) {
    throw unauthenticated(res, false);
  }

  let userId: string;
  try {
    userId = verifyAccessToken(token).sub;
  } catch (error) {
    if (error instanceof InvalidTokenError) throw unauthenticated(res, true);
    throw error;
  }

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: authUserSelect,
  });
  if (user === null) {
    throw unauthenticated(res, true);
  }

  req.user = user;
  next();
};

/**
 * Returns req.user in a handler mounted behind `authenticate`. A missing
 * user here is a server wiring bug (route not protected), so it surfaces as
 * a 500 rather than silently proceeding unauthenticated.
 */
export function requireAuthUser(req: Request): AuthUser {
  if (!req.user) {
    throw new Error("requireAuthUser() called on a route without the authenticate middleware");
  }
  return req.user;
}
