// Must be the first import: validates configuration and fails fast if invalid.
import { env } from "./config/env.js";
import { createApp } from "./app.js";
import { initPasswordHashing } from "./lib/password.js";
import { prisma } from "./lib/prisma.js";
import { createFeedManager } from "./modules/realtime/realtime.feed.js";
import { startBallNotificationListenerFromEnv } from "./modules/realtime/realtime.listener.js";
import { startSimulatorLeadership } from "./modules/simulator/simulator.leadership.js";
import { createSimulatorOrchestrator } from "./modules/simulator/simulator.orchestrator.js";
import { createSimulatorRepository } from "./modules/simulator/simulator.repository.js";
import { startServer } from "./startServer.js";

/** Error class and code only (e.g. "Error (EADDRINUSE)"); never messages or values. */
function describeStartupError(error: unknown): string {
  if (!(error instanceof Error)) return "unknown error";
  const code = (error as { code?: unknown }).code;
  return `${error.name}${typeof code === "string" ? ` (${code})` : ""}`;
}

try {
  // Initialises the login dummy hash BEFORE the server accepts requests.
  const server = await startServer({ initPasswordHashing, createApp, port: env.PORT });

  const repository = createSimulatorRepository(prisma);
  // The demo match runs only while this process holds simulator leadership.
  const orchestrator = createSimulatorOrchestrator({
    repository,
    random: Math.random,
  });
  // Never throws: without a usable DIRECT_DATABASE_URL it logs an error and
  // returns null, and the HTTP server keeps running.
  const leadership = startSimulatorLeadership({
    directDatabaseUrl: env.DIRECT_DATABASE_URL,
    onLeader: (signal) => orchestrator.run(signal),
  });

  // Per-match feeds on this instance: they read deliveries from PostgreSQL
  // when notified and serve subscribers (the WebSocket gateway, later).
  const feeds = createFeedManager({ store: repository });
  // Every instance listens for ball notifications on its own connection,
  // independently of leadership. Never throws and never blocks startup: it
  // retries in the background, and without a usable DIRECT_DATABASE_URL it
  // logs an error and returns null.
  const listener = startBallNotificationListenerFromEnv({
    directDatabaseUrl: env.DIRECT_DATABASE_URL,
    onNotification: (notification) => feeds.onNotification(notification),
    onConnected: (event) => {
      if (event.reconnect) console.log("[realtime-listener] reconnected: catching up active feeds");
      feeds.onListenerConnected(event);
    },
  });
  void listener?.ready.then((ready) => {
    if (ready) console.log("[realtime-listener] ready");
  });

  let shuttingDown = false;
  const shutdown = (signal: NodeJS.Signals): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`${signal} received, shutting down`);
    // Force exit if connections do not drain in time.
    setTimeout(() => process.exit(1), 10_000).unref();
    // Stop listening and release leadership first (each bounded: at most
    // ~5 s), then close the HTTP server and the database pool.
    // Feeds stop after the listener, so no notification reaches a stopped feed.
    const stopRealtime = (listener?.stop() ?? Promise.resolve()).then(() => feeds.stop());
    void Promise.allSettled([stopRealtime, leadership?.stop()])
      .finally(() => {
        server.close(() => {
          prisma.$disconnect().finally(() => process.exit(0));
        });
      });
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
} catch (error) {
  console.error(`[startup] Server failed to start: ${describeStartupError(error)}. Exiting.`);
  await prisma.$disconnect().catch(() => {});
  process.exitCode = 1;
}
