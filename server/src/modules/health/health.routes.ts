import { Router } from "express";

export const healthRouter = Router();

// Public liveness check. Response unchanged from the original server.ts.
healthRouter.get("/health", (_req, res) => {
  res.status(200).json({ status: "ok" });
});
