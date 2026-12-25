// Must be the first import: validates configuration and fails fast if invalid.
import { env } from "./config/env.js";
import { createApp } from "./app.js";
import { initPasswordHashing } from "./lib/password.js";
import { prisma } from "./lib/prisma.js";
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

  const shutdown = (signal: NodeJS.Signals): void => {
    console.log(`${signal} received, shutting down`);
    // Force exit if connections do not drain in time.
    setTimeout(() => process.exit(1), 10_000).unref();
    server.close(() => {
      prisma.$disconnect().finally(() => process.exit(0));
    });
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
} catch (error) {
  console.error(`[startup] Server failed to start: ${describeStartupError(error)}. Exiting.`);
  await prisma.$disconnect().catch(() => {});
  process.exitCode = 1;
}
