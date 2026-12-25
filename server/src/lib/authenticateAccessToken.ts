import { unauthenticatedError } from "../errors/unauthenticated.js";
import type { AuthUser } from "../modules/auth/auth.types.js";
import { InvalidTokenError, verifyAccessToken } from "./jwt.js";
import { prisma } from "./prisma.js";

/** Fields of an authenticated user. passwordHash is never selected. */
const authUserSelect = {
  id: true,
  name: true,
  email: true,
  role: true,
} as const;

/**
 * Authenticates an access token, independently of how it was transported
 * (HTTP Authorization header today; other transports may reuse it).
 *
 * 1. Verifies the token with verifyAccessToken() (signature, algorithm,
 *    issuer, audience, expiry, claim shape).
 * 2. Loads the user by the token's `sub` from the database, selecting only
 *    { id, name, email, role }: the role is always the CURRENT database
 *    value, never taken from the token.
 *
 * Throws unauthenticatedError("invalid_token") (401, generic body, RFC 6750
 * header) for an invalid or expired token and for a user that no longer
 * exists, so callers cannot tell these cases apart. Database errors are not
 * caught: they propagate unchanged, so they surface as 500s and are never
 * mistaken for an authentication failure.
 */
export async function authenticateAccessToken(token: string): Promise<AuthUser> {
  let userId: string;
  try {
    userId = verifyAccessToken(token).sub;
  } catch (error) {
    if (error instanceof InvalidTokenError) throw unauthenticatedError("invalid_token");
    throw error;
  }

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: authUserSelect,
  });
  if (user === null) {
    throw unauthenticatedError("invalid_token");
  }
  return user;
}
