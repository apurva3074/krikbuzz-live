import type { Server } from "node:http";
import type { Express } from "express";

export interface StartServerDeps {
  /** Startup work that must finish before any request is accepted. */
  initPasswordHashing: () => Promise<void>;
  createApp: () => Express;
  port: number;
  log?: (message: string) => void;
}

/**
 * Starts the HTTP server only after startup initialisation has completed,
 * so the first request is served exactly like every later one (e.g. the
 * login dummy hash already exists).
 *
 * Rejects — without ever listening — if initialisation fails, and rejects
 * if the port cannot be bound. Dependencies are injected for testability.
 */
export async function startServer({
  initPasswordHashing,
  createApp,
  port,
  log = console.log,
}: StartServerDeps): Promise<Server> {
  await initPasswordHashing();

  const app = createApp();
  return new Promise<Server>((resolve, reject) => {
    // Express 5 calls this once: with an error if listening fails.
    const server = app.listen(port, (error?: Error) => {
      if (error) {
        reject(error);
        return;
      }
      log(`Server running on port ${port}`);
      resolve(server);
    });
  });
}
