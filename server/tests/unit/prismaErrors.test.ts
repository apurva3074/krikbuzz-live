import { describe, expect, it } from "vitest";
import { Prisma } from "../../src/generated/prisma/client.js";
import { isPoolExhaustedError } from "../../src/lib/prismaErrors.js";
import { SimulatorRepositoryError } from "../../src/modules/simulator/simulator.errors.js";

const CLIENT_VERSION = "6.19.3";
const POOL_MESSAGE =
  "Timed out fetching a new connection from the connection pool. More info: http://pris.ly/d/connection-pool (Current connection pool timeout: 10, connection limit: 10)";

const known = (code: string, meta?: Record<string, unknown>, message = "Prisma error") =>
  new Prisma.PrismaClientKnownRequestError(message, { code, clientVersion: CLIENT_VERSION, meta });

describe("isPoolExhaustedError", () => {
  it.each<[string, unknown]>([
    ["P2024 on a warm pool", known("P2024", { connection_limit: 10, timeout: 10 }, POOL_MESSAGE)],
    ["the cold-pool timeout (an initialization error without a code)", new Prisma.PrismaClientInitializationError(POOL_MESSAGE, CLIENT_VERSION)],
    [
      "P2028 when a transaction could not start in time",
      known("P2028", { error: "Unable to start a transaction in the given time." }, "Transaction API error: Unable to start a transaction in the given time."),
    ],
  ])("is true for %s", (_label, error) => {
    expect(isPoolExhaustedError(error)).toBe(true);
  });

  it.each<[string, unknown]>([
    [
      "P2028 for an expired transaction",
      known("P2028", { error: "Transaction already closed: A query cannot be executed on an expired transaction. The timeout for this transaction was 500 ms." }),
    ],
    ["P2028 for an unknown transaction", known("P2028", { error: "Transaction not found." })],
    ["P2028 without details", known("P2028")],
    ["another known error (a unique violation)", known("P2002", { target: ["email"] })],
    ["an unreachable server at startup", new Prisma.PrismaClientInitializationError("Can't reach database server at `db:5432`", CLIENT_VERSION)],
    ["a plain Error with the pool message", new Error(POOL_MESSAGE)],
    ["a repository error", new SimulatorRepositoryError("DATABASE_ERROR", "down")],
    ["null", null],
    ["a string", POOL_MESSAGE],
  ])("is false for %s", (_label, error) => {
    expect(isPoolExhaustedError(error)).toBe(false);
  });
});
