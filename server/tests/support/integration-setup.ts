import { assertSafeTestDatabase, readEnvFile } from "./test-db-guard.js";

/**
 * Runs inside every integration test worker before its test file loads.
 * Re-checks the DATABASE_URL the worker will actually use, as a second line
 * of defence behind globalSetup.
 */
const devEnv = readEnvFile(new URL("../../.env", import.meta.url));

assertSafeTestDatabase(process.env.DATABASE_URL, [devEnv.DATABASE_URL]);
