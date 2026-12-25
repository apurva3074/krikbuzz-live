import { Router } from "express";
import { authRouter } from "../modules/auth/auth.routes.js";
import { healthRouter } from "../modules/health/health.routes.js";

/** Everything mounted under /api. */
export const apiRouter = Router();

apiRouter.use(healthRouter); // GET /api/health
apiRouter.use("/auth", authRouter); // /api/auth/*
