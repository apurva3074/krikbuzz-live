import express, { type Express } from "express";
import helmet from "helmet";
import { env } from "./config/env.js";
import { prisma } from "./lib/prisma.js";
import { errorHandler } from "./middleware/errorHandler.js";
import { notFound } from "./middleware/notFound.js";
import { LoginRateLimiter } from "./modules/auth/auth.rate-limit.js";
import type { ChatSendQueue } from "./modules/chat/chat.queue.js";
import type { ChatRateLimiter } from "./modules/chat/chat.rate-limit.js";
import { createChatRepository, type ChatRepository } from "./modules/chat/chat.repository.js";
import { createMatchCatalog } from "./modules/matches/matches.catalog.js";
import type { MatchesRouterDeps } from "./modules/matches/matches.routes.js";
import { createPredictionRepository, type PredictionRepository } from "./modules/predictions/predictions.repository.js";
import { createSimulatorRepository } from "./modules/simulator/simulator.repository.js";
import { createPlayerDirectory } from "./modules/teams/players.directory.js";
import { createApiRouter } from "./routes/index.js";
import type { AiClient } from "./modules/ai/ai.client.js";
import { createAiClientFromEnv } from "./modules/ai/ai.factory.js";
import { createAskService } from "./modules/ask/ask.service.js";
import type { AskRouterDeps } from "./modules/ask/ask.routes.js";
import { createMatchStatsRepository } from "./modules/ask/match.stats.repository.js";
import { type ChatModerator, createChatModerator } from "./modules/chat/chat.moderation.js";
import { createCommentaryRepository } from "./modules/commentary/commentary.repository.js";

export interface AppDeps {
  /**
   * What /api/matches uses. Defaults to the shared main-pool client, a
   * player directory on it, and no simulator command (POST
   * /api/matches/:id/simulate then answers 503); src/server.ts passes the
   * process's simulator orchestrator and its shared player directory.
   */
  matches?: Partial<MatchesRouterDeps>;
  /** Failed-login limits; defaults to one limiter per app from the LOGIN_* settings. */
  loginRateLimiter?: LoginRateLimiter;
  /** X-Forwarded-For hops trusted for the login limits' client address; defaults to WS_TRUSTED_PROXY_HOPS. */
  trustedProxyHops?: number;
  /** Predictions and leaderboard; defaults to a repository on the shared main-pool client. */
  predictions?: PredictionRepository;
  /** Match chat; defaults to a repository on the shared main-pool client and the default send limits. */
  chat?: { repository?: ChatRepository; rateLimiter?: ChatRateLimiter; queue?: ChatSendQueue; moderator?: ChatModerator };
  /**
   * The AI client for chat moderation and Ask the Match; null = AI off.
   * Defaults to the one the AI_* settings describe (off without a key).
   */
  ai?: AiClient | null;
  /** Ask the Match; defaults to facts from the main pool and a service on `ai`. */
  ask?: Partial<AskRouterDeps>;
}

/** A limiter configured from the validated LOGIN_* settings. */
export function loginRateLimiterFromEnv(): LoginRateLimiter {
  return new LoginRateLimiter({
    maxFailuresPerEmailAndIp: env.LOGIN_MAX_FAILURES_PER_EMAIL_AND_IP,
    maxFailuresPerIp: env.LOGIN_MAX_FAILURES_PER_IP,
    maxFailuresPerEmail: env.LOGIN_MAX_FAILURES_PER_EMAIL,
    windowMs: env.LOGIN_FAILURE_WINDOW_SECONDS * 1_000,
  });
}

/**
 * Builds the Express application without starting a server, so tests can
 * drive it directly with Supertest.
 */
export function createApp(deps: AppDeps = {}): Express {
  const app = express();

  app.use(helmet());
  app.use(express.json({ limit: "10kb" }));

  const matches: MatchesRouterDeps = {
    catalog: deps.matches?.catalog ?? createMatchCatalog(prisma),
    store: deps.matches?.store ?? createSimulatorRepository(prisma),
    commands: deps.matches?.commands ?? null,
    maxConcurrentHistoryReads: deps.matches?.maxConcurrentHistoryReads,
    players: deps.matches?.players ?? createPlayerDirectory(prisma),
    commentary: deps.matches?.commentary ?? createCommentaryRepository(prisma),
  };
  const ai = deps.ai !== undefined ? deps.ai : createAiClientFromEnv(env);
  const auth = {
    loginRateLimiter: deps.loginRateLimiter ?? loginRateLimiterFromEnv(),
    trustedProxyHops: deps.trustedProxyHops ?? env.WS_TRUSTED_PROXY_HOPS,
  };
  const predictions = { predictions: deps.predictions ?? createPredictionRepository(prisma) };
  const chat = {
    chat: deps.chat?.repository ?? createChatRepository(prisma),
    rateLimiter: deps.chat?.rateLimiter,
    queue: deps.chat?.queue,
    moderator: deps.chat?.moderator ?? createChatModerator(ai, { deadlineMs: env.AI_MODERATION_DEADLINE_MS }),
  };
  const ask: AskRouterDeps = {
    facts: deps.ask?.facts ?? createMatchStatsRepository(prisma),
    service: deps.ask?.service !== undefined ? deps.ask.service : ai === null ? null : createAskService(ai),
    rateLimiter: deps.ask?.rateLimiter,
  };
  app.use("/api", createApiRouter({ auth, matches, predictions, chat, ask }));

  app.use(notFound);
  app.use(errorHandler);

  return app;
}
