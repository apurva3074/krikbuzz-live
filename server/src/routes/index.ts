import { Router } from "express";
import { adminRouter } from "../modules/admin/admin.routes.js";
import { authRouter } from "../modules/auth/auth.routes.js";
import { healthRouter } from "../modules/health/health.routes.js";
import { createMatchesRouter, type MatchesRouterDeps } from "../modules/matches/matches.routes.js";

/** Everything mounted under /api. */
export function createApiRouter(deps: { matches: MatchesRouterDeps }): Router {
  const apiRouter = Router();
  apiRouter.use(healthRouter); // GET /api/health
  apiRouter.use("/auth", authRouter); // /api/auth/*
  apiRouter.use("/admin", adminRouter); // /api/admin/* — authenticate + ADMIN enforced router-wide
  apiRouter.use("/matches", createMatchesRouter(deps.matches)); // /api/matches/* — public reads; simulate is ADMIN-only
  return apiRouter;
}
