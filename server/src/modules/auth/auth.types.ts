import type { UserRole } from "../../generated/prisma/client.js";

/** The only user representation ever sent to clients. */
export interface PublicUser {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  createdAt: Date;
}

/** Response body of POST /api/auth/signup and POST /api/auth/login. */
export interface AuthResponse {
  /** Signed HS256 access token (see lib/jwt.ts). */
  token: string;
  user: PublicUser;
}
