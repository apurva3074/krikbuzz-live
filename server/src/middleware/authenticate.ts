import type { Request, RequestHandler } from "express";
import { unauthenticatedError } from "../errors/unauthenticated.js";
import { authenticateAccessToken } from "../lib/authenticateAccessToken.js";
import type { AuthUser } from "../modules/auth/auth.types.js";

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
 * Authenticates the request from its Bearer access token.
 *
 * 1. Requires `Authorization: Bearer <token>`           → else 401
 * 2. authenticateAccessToken() (lib/authenticateAccessToken.ts) verifies
 *    the token and loads the user by its `sub`            → 401 if invalid,
 *    expired or the user is gone (passwordHash never selected; role is the
 *    CURRENT database value, never taken from the token or the client)
 * 3. Sets req.user and calls next()
 *
 * Every 401 comes from unauthenticatedError() (errors/unauthenticated.ts):
 * one generic body per reason plus the matching WWW-Authenticate header.
 * Database errors are not swallowed: they propagate to the error handler
 * as 500 INTERNAL_ERROR, and next() is never called without a user.
 */
export const authenticate: RequestHandler = async (req, _res, next) => {
  const token = extractBearerToken(req.headers.authorization);
  if (token === null) {
    throw unauthenticatedError("missing_token");
  }

  req.user = await authenticateAccessToken(token);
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
