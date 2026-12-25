import { AppError } from "./AppError.js";

/**
 * The single source of 401 UNAUTHENTICATED errors for Bearer-token
 * authentication, used by the `authenticate` middleware and by any later
 * step that finds the authenticated user gone (e.g. GET /api/auth/me).
 *
 * - "missing_token": no usable `Authorization: Bearer <token>` header.
 * - "invalid_token": a token was presented but cannot be trusted (malformed,
 *   tampered, expired, wrong secret, or its user no longer exists).
 *
 * The body is generic and identical for every invalid-token cause, so
 * clients learn nothing about verification internals. The WWW-Authenticate
 * header follows RFC 6750 and is applied by the central error handler.
 */
export type UnauthenticatedReason = "missing_token" | "invalid_token";

const REALM = 'Bearer realm="krikbuzz-api"';

const RESPONSES: Record<UnauthenticatedReason, { message: string; challenge: string }> = {
  missing_token: { message: "Authentication required", challenge: REALM },
  invalid_token: {
    message: "Invalid or expired access token",
    challenge: `${REALM}, error="invalid_token"`,
  },
};

export function unauthenticatedError(reason: UnauthenticatedReason): AppError {
  const { message, challenge } = RESPONSES[reason];
  return new AppError(401, "UNAUTHENTICATED", message, undefined, {
    headers: { "WWW-Authenticate": challenge },
  });
}
