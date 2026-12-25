import { Router } from "express";
import { adminRouter } from "../modules/admin/admin.routes.js";
import { authRouter } from "../modules/auth/auth.routes.js";
import { healthRouter } from "../modules/health/health.routes.js";

/** Everything mounted under /api. */
export const apiRouter = Router();

apiRouter.use(healthRouter); // GET /api/health
apiRouter.use("/auth", authRouter); // /api/auth/*
apiRouter.use("/admin", adminRouter); // /api/admin/* — authenticate + ADMIN enforced router-wide
