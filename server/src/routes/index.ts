import { Router } from "express";
import { adminRouter } from "../modules/admin/admin.routes.js";
import { type AuthRouterDeps, createAuthRouter } from "../modules/auth/auth.routes.js";
import { type ChatRouterDeps, createChatRouter } from "../modules/chat/chat.routes.js";
import { healthRouter } from "../modules/health/health.routes.js";
import { createMatchesRouter, type MatchesRouterDeps } from "../modules/matches/matches.routes.js";
import { createPredictionsRouter, type PredictionsRouterDeps } from "../modules/predictions/predictions.routes.js";

/** Everything mounted under /api. */
export function createApiRouter(deps: {
  auth: AuthRouterDeps;
  matches: MatchesRouterDeps;
  predictions: PredictionsRouterDeps;
  chat: ChatRouterDeps;
}): Router {
  const apiRouter = Router();
  apiRouter.use(healthRouter); // GET /api/health
  apiRouter.use("/auth", createAuthRouter(deps.auth)); // /api/auth/* — failed logins rate-limited
  apiRouter.use("/admin", adminRouter); // /api/admin/* — authenticate + ADMIN enforced router-wide
  apiRouter.use("/matches", createMatchesRouter(deps.matches)); // /api/matches/* — public reads; simulate is ADMIN-only
  apiRouter.use("/matches", createPredictionsRouter(deps.predictions)); // predictions (authenticated) and leaderboard (public)
  apiRouter.use("/matches", createChatRouter(deps.chat)); // chat: history public, sending authenticated
  return apiRouter;
}
