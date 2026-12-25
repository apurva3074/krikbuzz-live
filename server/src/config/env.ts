import { fileURLToPath } from "node:url";
import { config } from "dotenv";
import { parseEnv } from "./env.schema.js";

/**
 * Validated application configuration. Import `env` instead of reading
 * process.env anywhere else in the codebase.
 *
 * - Loads server/.env (resolved relative to this file, so it works from both
 *   src/ under tsx and dist/ under node, regardless of the working directory).
 * - Existing process environment variables always win over .env values.
 * - Under NODE_ENV=test, .env is NOT loaded: tests get their configuration
 *   only from .env.test via vitest.config.ts, so the development database
 *   and secrets can never leak into a test run.
 * - Throws at import time if anything is invalid (fail fast).
 */
if (process.env.NODE_ENV !== "test") {
  config({
    path: fileURLToPath(new URL("../../.env", import.meta.url)),
    quiet: true,
  });
}

export const env = parseEnv(process.env);
