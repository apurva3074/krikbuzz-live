import { assertSafeTestDatabase, readEnvFile, readTestHostPolicy } from "./test-db-guard.js";

/**
 * Runs inside every integration test worker before its test file loads.
 * Re-checks the DATABASE_URL the worker will actually use, as a second line
 * of defence behind globalSetup.
 */
const devEnv = readEnvFile(new URL("../../.env", import.meta.url));

assertSafeTestDatabase(process.env.DATABASE_URL, [devEnv.DATABASE_URL, devEnv.DIRECT_DATABASE_URL], readTestHostPolicy(process.env));

/**
 * Mirror production startup (src/server.ts → startServer): integration tests
 * build the app with createApp() directly, so perform the same startup
 * initialisation before any request is sent. Imported only after the guard
 * has passed.
 */
const { initPasswordHashing } = await import("../../src/lib/password.js");
await initPasswordHashing();
