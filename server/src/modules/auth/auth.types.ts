import type { UserRole } from "../../generated/prisma/client.js";

/** The only user representation ever sent to clients. */
export interface PublicUser {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  createdAt: Date;
}

/**
 * The authenticated user attached to `req.user` by the authenticate
 * middleware. Loaded from the database on every request (never from the
 * JWT), so `role` is always the current database value.
 */
export interface AuthUser {
  id: string;
  name: string;
  email: string;
  role: UserRole;
}

/** Response body of GET /api/auth/me. */
export interface MeResponse {
  user: PublicUser;
}

/** Response body of POST /api/auth/signup and POST /api/auth/login. */
export interface AuthResponse {
  /** Signed HS256 access token (see lib/jwt.ts). */
  token: string;
  user: PublicUser;
}
