import { env } from "../config/env.js";
import { PrismaClient } from "../generated/prisma/client.js";
import { describePool, resolvePool } from "./databasePool.js";

/** The main pool: DATABASE_POOL_SIZE connections unless DATABASE_URL sets connection_limit. */
const mainPool = resolvePool(env.DATABASE_URL, {
  connectionLimit: env.DATABASE_POOL_SIZE,
  poolTimeoutSeconds: env.DATABASE_POOL_TIMEOUT_SECONDS,
});

/** Pool sizes for the startup log; never the URL. */
export const databasePoolSummary: readonly string[] = [describePool("main", mainPool)];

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
