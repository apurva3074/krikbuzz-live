import { prisma } from "../../src/lib/prisma.js";
import { assertSafeTestDatabase, readEnvFile, readTestHostPolicy } from "./test-db-guard.js";

const devEnv = readEnvFile(new URL("../../.env", import.meta.url));

/**
 * Empties every table touched by tests. DESTRUCTIVE: re-asserts the test
 * database guard (name, host allowlist, development URLs) immediately before
 * truncating, independently of the globalSetup/setupFiles checks, so it
 * refuses any target that is not the declared test host.
 *
 * CASCADE from "User" and "Match" reaches every other table (MatchState,
 * Ball, Commentary, Prediction, ChatMessage, MatchResult). TRUNCATE is not a row-level
 * DELETE, so the append-only "Ball" trigger does not block it.
 */
export async function resetDatabase(): Promise<void> {
  assertSafeTestDatabase(process.env.DATABASE_URL, [devEnv.DATABASE_URL, devEnv.DIRECT_DATABASE_URL], readTestHostPolicy(process.env));
  await prisma.$executeRawUnsafe('TRUNCATE TABLE "User", "Match" CASCADE');
}

export { prisma };
