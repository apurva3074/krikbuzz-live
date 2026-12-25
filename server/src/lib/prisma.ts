import { env } from "../config/env.js";
import { PrismaClient } from "../generated/prisma/client.js";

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
  datasourceUrl: env.DATABASE_URL,
  omit: {
    user: { passwordHash: true },
  },
});
