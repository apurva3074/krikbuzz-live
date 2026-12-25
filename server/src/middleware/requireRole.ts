import type { RequestHandler } from "express";
import { AppError } from "../errors/AppError.js";
import type { UserRole } from "../generated/prisma/client.js";
import { requireAuthUser } from "./authenticate.js";

/**
 * Role-based authorization. Must be mounted AFTER `authenticate`:
 *
 *   router.get("/x", authenticate, requireRole(UserRole.ADMIN), handler);
 *
 * - Reads the role only from req.user, which `authenticate` loaded from the
 *   database on this request. Headers, query parameters, body fields and
 *   JWT claims are never consulted, and no extra database query is made.
 * - Authenticated but not permitted → 403 FORBIDDEN.
 * - Mounted without `authenticate` → requireAuthUser() throws → 500, so a
 *   wiring mistake fails closed instead of letting the request through.
 *
 * At least one role is required (enforced by the type and at runtime).
 */
export function requireRole(...allowedRoles: [UserRole, ...UserRole[]]): RequestHandler {
  if (allowedRoles.length === 0) {
    throw new TypeError("requireRole() needs at least one allowed role");
  }
  const allowed: ReadonlySet<UserRole> = new Set(allowedRoles);

  return (req, _res, next) => {
    const { role } = requireAuthUser(req);

    if (!allowed.has(role)) {
      throw new AppError(403, "FORBIDDEN", "You do not have permission to perform this action");
    }

    next();
  };
}
