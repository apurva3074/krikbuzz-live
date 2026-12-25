// Must be the first import: validates configuration and fails fast if invalid.
import { env } from "./config/env.js";
import { createApp } from "./app.js";
import { initPasswordHashing } from "./lib/password.js";
import { prisma } from "./lib/prisma.js";
import { startSimulatorLeadership } from "./modules/simulator/simulator.leadership.js";
import { startServer } from "./startServer.js";

/** Error class and code only (e.g. "Error (EADDRINUSE)"); never messages or values. */
function describeStartupError(error: unknown): string {
  if (!(error instanceof Error)) return "unknown error";
  const code = (error as { code?: unknown }).code;
  return `${error.name}${typeof code === "string" ? ` (${code})` : ""}`;
}

/**
 * Leader work placeholder: the ball loop arrives in a later module. Until
 * then the leader only holds the lock until its signal aborts.
 */
function holdLeadershipUntilAborted(signal: AbortSignal): Promise<void> {
  console.log("[simulator] leader: no simulator work is implemented yet");
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    signal.addEventListener("abort", () => resolve(), { once: true });
  });
}

try {
  // Initialises the login dummy hash BEFORE the server accepts requests.
  const server = await startServer({ initPasswordHashing, createApp, port: env.PORT });

  // Never throws: without a usable DIRECT_DATABASE_URL it logs an error and
  // returns null, and the HTTP server keeps running.
  const leadership = startSimulatorLeadership({
    directDatabaseUrl: env.DIRECT_DATABASE_URL,
    onLeader: holdLeadershipUntilAborted,
  });

  let shuttingDown = false;
  const shutdown = (signal: NodeJS.Signals): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`${signal} received, shutting down`);
    // Force exit if connections do not drain in time.
    setTimeout(() => process.exit(1), 10_000).unref();
    // Release leadership first (bounded: at most ~5 s for leader work).
    void (leadership?.stop() ?? Promise.resolve())
      .catch(() => {})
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
