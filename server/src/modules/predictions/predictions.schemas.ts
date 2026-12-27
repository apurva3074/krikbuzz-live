import { z } from "zod";
import { API_BUCKETS } from "./predictions.scoring.js";

/** A sanity bound only; the innings' real limit comes from MatchState (INVALID_OVER → 400). */
export const MAX_OVER_INPUT = 1_000;

/**
 * POST /api/matches/:id/predictions body: `{ innings, over, bucket }`.
 * z.object() strips unknown keys, so a client-supplied `loopNo` (or user id,
 * points, status, ...) never reaches the service: the loop is always the
 * server's current MatchState.loopNo. Numbers must be JSON integers (no
 * strings, no decimals).
 */
export const submitPredictionSchema = z.object({
  innings: z.union([z.literal(1), z.literal(2)], { error: "innings must be 1 or 2" }),
  over: z
    .int({ error: "over must be an integer" })
    .min(0, { error: "over must be 0 or more" })
    .max(MAX_OVER_INPUT, { error: `over must be at most ${MAX_OVER_INPUT}` }),
  bucket: z.enum(API_BUCKETS, { error: `bucket must be one of ${API_BUCKETS.map((b) => `"${b}"`).join(", ")}` }),
});

export type SubmitPredictionInput = z.infer<typeof submitPredictionSchema>;
