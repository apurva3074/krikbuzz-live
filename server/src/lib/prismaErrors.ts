import { Prisma } from "../generated/prisma/client.js";

/**
 * True only for an actual Prisma connection-pool acquisition timeout: the
 * query (or transaction) waited for a free connection of this process's
 * pool and gave up. Retrying immediately only adds to the queue, so callers
 * shed such requests instead of retrying them.
 *
 * Exactly three forms (observed with Prisma 6.19 against PostgreSQL):
 * - P2024 "Timed out fetching a new connection from the connection pool", a
 *   known request error, once the pool has connected before;
 * - the same message as a PrismaClientInitializationError (no code) when the
 *   pool times out before its first connection was established;
 * - P2028 whose meta.error is "Unable to start a transaction in the given
 *   time.": an interactive transaction's maxWait expired before it obtained
 *   a connection.
 *
 * Every other P2028 (an expired, closed or unknown transaction) and every
 * other initialization error (unreachable server, authentication failure)
 * is NOT pool exhaustion: it stays an ordinary database error.
 */
export function isPoolExhaustedError(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (error.code === "P2024") return true;
    if (error.code === "P2028") {
      const detail = (error.meta as { error?: unknown } | undefined)?.error;
      return detail === TRANSACTION_START_TIMEOUT;
    }
    return false;
  }
  return error instanceof Prisma.PrismaClientInitializationError && error.message.startsWith(POOL_TIMEOUT_MESSAGE);
}

const POOL_TIMEOUT_MESSAGE = "Timed out fetching a new connection from the connection pool";
const TRANSACTION_START_TIMEOUT = "Unable to start a transaction in the given time.";
