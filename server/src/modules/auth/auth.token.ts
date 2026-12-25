import type { PublicUser } from "./auth.types.js";

/**
 * ─── TEMPORARY IMPLEMENTATION BOUNDARY (Task 02.4) ──────────────────────────
 *
 * Access-token issuance is out of scope until Task 02.5 (JWT generation).
 * Until then this returns `null` so the agreed `{ token, user }` response
 * shape is in place WITHOUT a fake or placeholder token that a client could
 * mistake for a credential.
 *
 * Task 02.5 replaces the body with a call to the JWT utility, changes the
 * return type to `string`, and tightens AuthResponse.token accordingly.
 * This is the only place the auth module obtains a token.
 * ────────────────────────────────────────────────────────────────────────────
 */
export function issueAccessToken(_user: PublicUser): string | null {
  return null;
}
