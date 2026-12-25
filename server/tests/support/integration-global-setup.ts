import { assertSafeTestDatabase, readEnvFile } from "./test-db-guard.js";

/**
 * Runs once in the main Vitest process before any integration test file.
 * Throwing here aborts the whole integration run.
 */
export default function setup(): void {
  const testEnv = readEnvFile(new URL("../../.env.test", import.meta.url));
  const devEnv = readEnvFile(new URL("../../.env", import.meta.url));

  const target = assertSafeTestDatabase(testEnv.DATABASE_URL, [
    devEnv.DATABASE_URL,
  ]);

  console.log(`[integration] using test database "${target.database}"`);
}
