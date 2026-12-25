import { Router } from "express";
import { UserRole } from "../../generated/prisma/client.js";
import { authenticate } from "../../middleware/authenticate.js";
import { requireRole } from "../../middleware/requireRole.js";

/**
 * Admin router, mounted at /api/admin.
 *
 * Protected by default: the router-level guard below runs before EVERY
 * route defined on this router, now and in future —
 *   1. authenticate               → 401 if no/invalid token or user gone
 *   2. requireRole(UserRole.ADMIN) → 403 unless the current DB role is ADMIN
 * Individual admin routes must NOT repeat these middlewares. Because the
 * guard runs first, unknown paths under /api/admin also return 401/403 to
 * non-admins (only an authenticated ADMIN receives 404).
 */
export const adminRouter = Router();

adminRouter.use(authenticate, requireRole(UserRole.ADMIN));

/**
 * ─── VERIFICATION ROUTE (Task 02.7) — not a business feature ──────────────
 * GET /api/admin/test proves authentication + ADMIN authorization end to end.
 * To remove it: delete this route handler (and its integration tests).
 * The router-level guard above stays in place for real admin routes.
 * ────────────────────────────────────────────────────────────────────────────
 */
adminRouter.get("/test", (_req, res) => {
  // Minimal response: no user data.
  res.status(200).json({ status: "ok", access: "admin" });
});
