import { prisma } from "../../src/lib/prisma.js";
import { assertSafeTestDatabase, readEnvFile } from "./test-db-guard.js";

const devEnv = readEnvFile(new URL("../../.env", import.meta.url));

/**
 * Empties every table touched by tests. DESTRUCTIVE: re-asserts the test
 * database guard immediately before truncating, independently of the
 * globalSetup/setupFiles checks, so it cannot run against development.
 */
export async function resetDatabase(): Promise<void> {
  assertSafeTestDatabase(process.env.DATABASE_URL, [devEnv.DATABASE_URL]);
  await prisma.$executeRawUnsafe('TRUNCATE TABLE "User" CASCADE');
}

export { prisma };
