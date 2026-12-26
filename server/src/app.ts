import express, { type Express } from "express";
import helmet from "helmet";
import { prisma } from "./lib/prisma.js";
import { errorHandler } from "./middleware/errorHandler.js";
import { notFound } from "./middleware/notFound.js";
import { createMatchCatalog } from "./modules/matches/matches.catalog.js";
import type { MatchesRouterDeps } from "./modules/matches/matches.routes.js";
import { createSimulatorRepository } from "./modules/simulator/simulator.repository.js";
import { createPlayerDirectory } from "./modules/teams/players.directory.js";
import { createApiRouter } from "./routes/index.js";

export interface AppDeps {
  /**
   * What /api/matches uses. Defaults to the shared main-pool client, a
   * player directory on it, and no simulator command (POST
   * /api/matches/:id/simulate then answers 503); src/server.ts passes the
   * process's simulator orchestrator and its shared player directory.
   */
  matches?: Partial<MatchesRouterDeps>;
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
  };
  app.use("/api", createApiRouter({ matches }));

  app.use(notFound);
  app.use(errorHandler);

  return app;
}
