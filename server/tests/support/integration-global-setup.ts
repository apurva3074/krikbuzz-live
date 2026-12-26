import { assertSafeTestDatabase, readEnvFile, readTestHostPolicy } from "./test-db-guard.js";

/**
 * Runs once in the main Vitest process before any integration test file.
 * Throwing here aborts the whole integration run.
 */
export default function setup(): void {
  const testEnv = readEnvFile(new URL("../../.env.test", import.meta.url));
  const devEnv = readEnvFile(new URL("../../.env", import.meta.url));

  const protectedUrls = [devEnv.DATABASE_URL, devEnv.DIRECT_DATABASE_URL];
  const policy = readTestHostPolicy(testEnv);
  const target = assertSafeTestDatabase(testEnv.DATABASE_URL, protectedUrls, policy);
  // The direct URL (leadership and listener tests) must pass the same guard.
  if (testEnv.DIRECT_DATABASE_URL) assertSafeTestDatabase(testEnv.DIRECT_DATABASE_URL, protectedUrls, policy);

  console.log(`[integration] using test database "${target.database}"`);
}
