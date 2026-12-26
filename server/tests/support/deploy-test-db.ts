/**
 * Applies pending Prisma migrations to the TEST database only.
 *
 *   npm run db:deploy:test
 *
 * Reads DATABASE_URL from server/.env.test, enforces the test database guard,
 * then runs `prisma migrate deploy` (applies pending migrations; never resets
 * or drops data). The URL is passed via the child's environment and is never
 * printed.
 */
import { spawnSync } from "node:child_process";
import { assertSafeTestDatabase, readEnvFile, readTestHostPolicy } from "./test-db-guard.js";

const testEnv = readEnvFile(new URL("../../.env.test", import.meta.url));
const devEnv = readEnvFile(new URL("../../.env", import.meta.url));

const target = assertSafeTestDatabase(testEnv.DATABASE_URL, [devEnv.DATABASE_URL, devEnv.DIRECT_DATABASE_URL], readTestHostPolicy(testEnv));
console.log(`[db:deploy:test] applying migrations to test database "${target.database}"`);

const result = spawnSync("npx", ["prisma", "migrate", "deploy"], {
  cwd: new URL("../..", import.meta.url),
  env: { ...process.env, DATABASE_URL: testEnv.DATABASE_URL },
  stdio: "inherit",
  shell: process.platform === "win32",
});

process.exit(result.status ?? 1);
