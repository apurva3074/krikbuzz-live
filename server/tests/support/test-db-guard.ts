import { existsSync, readFileSync } from "node:fs";
import { parse } from "dotenv";

/**
 * Mandatory safety guard for integration tests.
 *
 * Integration tests create and truncate data, so they must only ever run
 * against a dedicated test database. This module is pure (no side effects);
 * it is invoked from the integration project's globalSetup and setupFiles.
 *
 * Error messages deliberately never include connection strings, because
 * they contain credentials. Only database names are reported.
 */

export interface DatabaseTarget {
  /** Hostname, lower-cased, with Neon's "-pooler" suffix removed. */
  host: string;
  /** Database name from the URL path. */
  database: string;
}

const TEST_DB_SUFFIX = "_test";

export class UnsafeTestDatabaseError extends Error {
  constructor(reason: string) {
    super(`Refusing to run integration tests: ${reason}`);
    this.name = "UnsafeTestDatabaseError";
  }
}

export function parseDatabaseUrl(url: string): DatabaseTarget {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new UnsafeTestDatabaseError("DATABASE_URL is not a valid URL.");
  }

  if (parsed.protocol !== "postgresql:" && parsed.protocol !== "postgres:") {
    throw new UnsafeTestDatabaseError(
      "DATABASE_URL must use the postgresql:// protocol.",
    );
  }

  const database = decodeURIComponent(parsed.pathname.replace(/^\//, ""));
  if (!database) {
    throw new UnsafeTestDatabaseError("DATABASE_URL does not name a database.");
  }

  // Neon exposes the same database through a pooled ("-pooler") and a direct
  // hostname; treat both as the same server.
  const host = parsed.hostname.toLowerCase().replace(/-pooler(?=\.)/, "");

  return { host, database };
}

/**
 * Throws unless `testUrl` points at a database whose name ends in "_test"
 * and which is not the same database as any of `protectedUrls`
 * (the development database).
 */
export function assertSafeTestDatabase(
  testUrl: string | undefined,
  protectedUrls: ReadonlyArray<string | undefined>,
): DatabaseTarget {
  if (!testUrl) {
    throw new UnsafeTestDatabaseError(
      "no test DATABASE_URL is configured. Create server/.env.test pointing at " +
        "the dedicated test database (e.g. krikbuzz_test).",
    );
  }

  const target = parseDatabaseUrl(testUrl);

  if (!target.database.endsWith(TEST_DB_SUFFIX)) {
    throw new UnsafeTestDatabaseError(
      `database "${target.database}" does not end in "${TEST_DB_SUFFIX}".`,
    );
  }

  for (const protectedUrl of protectedUrls) {
    if (!protectedUrl) continue;

    if (protectedUrl === testUrl) {
      throw new UnsafeTestDatabaseError(
        "the test DATABASE_URL is identical to the development DATABASE_URL.",
      );
    }

    let other: DatabaseTarget;
    try {
      other = parseDatabaseUrl(protectedUrl);
    } catch {
      // An unparseable development URL cannot match a valid test target.
      continue;
    }

    if (other.host === target.host && other.database === target.database) {
      throw new UnsafeTestDatabaseError(
        `database "${target.database}" is the development database.`,
      );
    }
  }

  return target;
}

/** Reads a dotenv file without touching process.env. Missing file → {}. */
export function readEnvFile(path: string | URL): Record<string, string> {
  if (!existsSync(path)) return {};
  return parse(readFileSync(path));
}
