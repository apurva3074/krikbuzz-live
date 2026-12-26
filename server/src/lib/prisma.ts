import { env } from "../config/env.js";
import { PrismaClient } from "../generated/prisma/client.js";
import { describePool, resolvePool } from "./databasePool.js";

/** The main pool: DATABASE_POOL_SIZE connections unless DATABASE_URL sets connection_limit. */
const mainPool = resolvePool(env.DATABASE_URL, {
  connectionLimit: env.DATABASE_POOL_SIZE,
  poolTimeoutSeconds: env.DATABASE_POOL_TIMEOUT_SECONDS,
});

/** The simulator's pool: always SIMULATOR_DATABASE_POOL_SIZE connections. */
const simulatorPool = resolvePool(env.DATABASE_URL, {
  connectionLimit: env.SIMULATOR_DATABASE_POOL_SIZE,
  poolTimeoutSeconds: env.DATABASE_POOL_TIMEOUT_SECONDS,
  fixedSize: true,
});

/** Pool sizes for the startup log; never the URL. */
export const databasePoolSummary: readonly string[] = [describePool("main", mainPool), describePool("simulator", simulatorPool)];

/**
 * The single shared Prisma Client for the application.
 *
 * `omit.user.passwordHash` excludes the password hash from every User query
 * result by default (and from the inferred TypeScript result types). Code
 * that genuinely needs the hash — only credential verification at login —
 * must opt in explicitly per query, either with `select: { passwordHash: true }`
 * (used by auth.service login) or `omit: { passwordHash: false }`.
 */
export const prisma = new PrismaClient({
  datasourceUrl: mainPool.url,
  omit: {
    user: { passwordHash: true },
  },
});

/**
 * The simulator's own client: every simulator repository operation
 * (persistence, recovery, match creation, status) runs on it, never on
 * `prisma`, so a saturated main pool cannot delay simulator writes. Prisma
 * connects on the first query, so a non-leader instance opens no connection.
 */
export const simulatorPrisma = new PrismaClient({
  datasourceUrl: simulatorPool.url,
  omit: {
    user: { passwordHash: true },
  },
});

/** Disconnects every client; never throws, so shutdown always completes. */
export async function disconnectDatabases(clients: readonly { $disconnect(): Promise<void> }[] = [prisma, simulatorPrisma]): Promise<void> {
  await Promise.allSettled(clients.map((client) => client.$disconnect()));
}
