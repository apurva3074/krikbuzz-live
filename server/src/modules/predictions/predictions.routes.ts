/**
 * Predictions, mounted at /api/matches next to the matches router
 * (contract: docs/api.md "Predictions and leaderboard").
 *
 *   POST /api/matches/:id/predictions      authenticated: predict an over's runs
 *   GET  /api/matches/:id/predictions/me   authenticated: the caller's predictions
 *   GET  /api/matches/:id/leaderboard      public: points per user
 *
 * Live match viewing stays public: only these prediction routes (not the
 * leaderboard) require a Bearer token.
 */
import { Router } from "express";
import { AppError } from "../../errors/AppError.js";
import { isPoolExhaustedError } from "../../lib/prismaErrors.js";
import { authenticate, requireAuthUser } from "../../middleware/authenticate.js";
import { validateBody } from "../../middleware/validate.js";
import { parseMatchId, RETRY_AFTER_SECONDS } from "../matches/matches.routes.js";
import type { PredictionRepository } from "./predictions.repository.js";
import { type SubmitPredictionInput, submitPredictionSchema } from "./predictions.schemas.js";

export interface PredictionsRouterDeps {
  predictions: PredictionRepository;
}

const notFound = () => new AppError(404, "NOT_FOUND", "Match not found");

/** Pool exhaustion sheds with 503 + Retry-After; anything else stays as it is (→ 500). */
function databaseError(error: unknown): unknown {
  if (isPoolExhaustedError(error)) {
    return new AppError(503, "SERVICE_UNAVAILABLE", "The server is busy; retry later", undefined, {
      headers: { "Retry-After": String(RETRY_AFTER_SECONDS) },
    });
  }
  return error;
}

async function guarded<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw databaseError(error);
  }
}

const CLOSED = {
  OVER_STARTED: () => new AppError(409, "OVER_STARTED", "Predictions for this over are closed: it has already started"),
  NOT_OPEN: () => new AppError(409, "PREDICTION_NOT_OPEN", "Predictions for this over are not open yet"),
  INVALID_OVER: () =>
    new AppError(400, "VALIDATION_ERROR", "Request validation failed", {
      formErrors: [],
      fieldErrors: { over: ["over is beyond the innings' last over"] },
    }),
} as const;

export function createPredictionsRouter(deps: PredictionsRouterDeps): Router {
  const router = Router();

  router.post("/:id/predictions", authenticate, validateBody(submitPredictionSchema), async (req, res) => {
    const matchId = parseMatchId(req.params.id);
    const { id: userId } = requireAuthUser(req);
    const input = req.body as SubmitPredictionInput;
    const result = await guarded(() => deps.predictions.submitPrediction({ userId, matchId, ...input }));
    switch (result.kind) {
      case "created":
        res.status(201).json({ prediction: result.prediction });
        return;
      case "match_not_found":
        throw notFound();
      case "duplicate":
        throw new AppError(409, "PREDICTION_EXISTS", "You have already made a prediction for this over");
      case "closed":
        throw CLOSED[result.reason]();
    }
  });

  router.get("/:id/predictions/me", authenticate, async (req, res) => {
    const matchId = parseMatchId(req.params.id);
    const { id: userId } = requireAuthUser(req);
    const result = await guarded(() => deps.predictions.listUserPredictions(userId, matchId));
    if (result === null) throw notFound();
    res.status(200).json({ matchId, currentLoopNo: result.currentLoopNo, predictions: result.predictions });
  });

  router.get("/:id/leaderboard", async (req, res) => {
    const matchId = parseMatchId(req.params.id);
    const leaderboard = await guarded(() => deps.predictions.loadLeaderboard(matchId));
    if (leaderboard === null) throw notFound();
    res.status(200).json({ leaderboard });
  });

  return router;
}
