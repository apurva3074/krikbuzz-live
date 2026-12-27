/**
 * Ask the Match, mounted at /api/matches (docs/api.md "Ask the Match").
 *
 *   POST /api/matches/:id/ask   authenticated: { question } -> an answer from the match's facts
 *
 * Authenticated and rate limited per user (each question is an AI call).
 * 200 with answered: true (answer + the facts it used) or answered: false
 * (a refusal: no data, a question the data cannot answer, or an answer that
 * could not be verified). 404 for an unknown match, 503 AI_UNAVAILABLE when
 * no AI is configured or it did not answer.
 */
import { Router } from "express";
import { z } from "zod";
import { AppError } from "../../errors/AppError.js";
import { isPoolExhaustedError } from "../../lib/prismaErrors.js";
import { authenticate, requireAuthUser } from "../../middleware/authenticate.js";
import { validateBody } from "../../middleware/validate.js";
import { AiError } from "../ai/ai.client.js";
import { ChatRateLimiter } from "../chat/chat.rate-limit.js";
import { parseMatchId, RETRY_AFTER_SECONDS } from "../matches/matches.routes.js";
import type { AskService } from "./ask.service.js";
import type { MatchFactsSource } from "./match.stats.repository.js";

export const ASK_MIN_CHARS = 3;
export const ASK_MAX_CHARS = 300;

/** Per user: 5 questions a minute and 30 an hour. */
export const DEFAULT_ASK_RATE_LIMITS = Object.freeze([
  { max: 5, windowMs: 60_000 },
  { max: 30, windowMs: 3_600_000 },
]);

export const askQuestionSchema = z.object({
  question: z
    .string({ error: "question is required" })
    .transform((text) => text.replace(/\s+/g, " ").trim())
    .refine((text) => [...text].length >= ASK_MIN_CHARS, { error: `Question must be at least ${ASK_MIN_CHARS} characters` })
    .refine((text) => [...text].length <= ASK_MAX_CHARS, { error: `Question must be at most ${ASK_MAX_CHARS} characters` })
    .refine((text) => !/[\u0000-\u001F\u007F-\u009F]/u.test(text), { error: "Question contains unsupported control characters" }),
});

export interface AskRouterDeps {
  facts: MatchFactsSource;
  /** Null when no AI is configured: every question answers 503. */
  service: AskService | null;
  rateLimiter?: ChatRateLimiter;
}

const aiUnavailable = (message: string) =>
  new AppError(503, "AI_UNAVAILABLE", message, undefined, { headers: { "Retry-After": String(RETRY_AFTER_SECONDS) } });

export function createAskRouter(deps: AskRouterDeps): Router {
  const router = Router();
  const limiter = deps.rateLimiter ?? new ChatRateLimiter(DEFAULT_ASK_RATE_LIMITS);

  router.post("/:id/ask", authenticate, validateBody(askQuestionSchema), async (req, res) => {
    const matchId = parseMatchId(req.params.id);
    const { id: userId } = requireAuthUser(req);
    const { question } = req.body as z.infer<typeof askQuestionSchema>;
    if (deps.service === null) throw aiUnavailable("Ask the Match is not available on this server");

    let release: () => void;
    try {
      release = limiter.begin(userId);
    } catch (error) {
      if (error instanceof AppError && error.status === 429) {
        throw new AppError(429, "TOO_MANY_REQUESTS", "You are asking questions too quickly. Try again shortly.", undefined, { headers: error.headers });
      }
      throw error;
    }

    try {
      let facts;
      try {
        facts = await deps.facts.loadMatchFacts(matchId);
      } catch (error) {
        if (isPoolExhaustedError(error)) {
          throw new AppError(503, "SERVICE_UNAVAILABLE", "The server is busy; retry later", undefined, { headers: { "Retry-After": String(RETRY_AFTER_SECONDS) } });
        }
        throw error;
      }
      if (facts === null) throw new AppError(404, "NOT_FOUND", "Match not found");
      const result = await deps.service.ask(facts, question);
      res.status(200).json(result);
    } catch (error) {
      // Server-side failures never count against the user.
      if (!(error instanceof AppError && error.status < 500)) release();
      if (error instanceof AiError) throw aiUnavailable("The assistant could not answer right now; try again shortly");
      throw error;
    }
  });

  return router;
}
