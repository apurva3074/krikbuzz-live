import type { UserRole } from "../../generated/prisma/client.js";

/** The only user representation ever sent to clients. */
export interface PublicUser {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  createdAt: Date;
}

/** Response body of POST /api/auth/signup (and, from Task 02.5, /login). */
export interface AuthResponse {
  /**
   * TEMPORARY (Task 02.4): always null until JWT issuance lands in Task 02.5,
   * at which point this becomes `string`. See auth.token.ts.
   */
  token: string | null;
  user: PublicUser;
}
