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
 * they contain credentials. Only database names are reported (never hosts).
 *
 * HOST ALLOWLIST (TEST_DATABASE_EXPECTED_HOST, TEST_DATABASE_PROTECTED_HOSTS,
 * both required in server/.env.test; the guard fails closed without them):
 * the target's host must equal the declared test host, and the declared test
 * host must not be a protected host. Protected = TEST_DATABASE_PROTECTED_HOSTS
 * (development and production hostnames) plus the hosts of the development
 * URLs in server/.env. Hosts are compared case-insensitively, with Neon's
 * "-pooler" suffix removed, so the pooled and direct endpoints of one compute
 * count as the same host.
 *
 * What this proves: every destructive test operation targets the host you
 * declared as the test host, and that host is none of the hosts you declared
 * (or configured locally) as development or production. On Neon a hostname
 * names one compute endpoint, which belongs to one branch.
 *
 * In addition, independently of all configuration, the known DEVELOPMENT and
 * LIVE endpoints are always refused and only INTENDED_TEST_DATABASE (one host,
 * one database name) is ever accepted (KNOWN_PROTECTED_DATABASE_HOSTS below).
 *
 * What it does NOT prove: that the declared host really is your test branch
 * (the declaration is only as correct as you made it), that the protected
 * list is complete, or anything about the data in the database. Separate
 * variable names never prove separate Neon branches; check the endpoint in
 * the Neon console when you set these values.
 */

export interface DatabaseTarget {
  /** Hostname, lower-cased, with Neon's "-pooler" suffix removed. */
  host: string;
  /** Database name from the URL path. */
  database: string;
}

const TEST_DB_SUFFIX = "_test";

/**
 * Krickbuzz's Neon endpoints that tests must NEVER reach, whatever the
 * environment files say (normalised form: lower case, no "-pooler"). Fixed
 * in code so that a wrong or missing TEST_DATABASE_PROTECTED_HOSTS cannot
 * unprotect them. Hostnames only, never credentials.
 *
 * DEVELOPMENT's database is also named "krikbuzz_test", so the "_test" name
 * rule alone cannot tell it apart: only the host does.
 */
export const KNOWN_PROTECTED_DATABASE_HOSTS: Readonly<Record<"development" | "live", string>> = Object.freeze({
  development: "ep-summer-mountain-bihe5adu.c-5.ap-southeast-1.aws.neon.tech",
  live: "ep-dark-scene-bs3idfix.c-7.ap-southeast-1.aws.neon.tech",
});

/**
 * The ONLY database destructive test operations may target: exactly this
 * host (pooled or direct) and database name. Anything else is refused, even
 * when the environment files agree with each other.
 */
export const INTENDED_TEST_DATABASE: Readonly<DatabaseTarget> = Object.freeze({
  host: "ep-muddy-bonus-bigzgpqg.c-5.ap-southeast-1.aws.neon.tech",
  database: "krikbuzz_test",
});

/** Refuses the known DEVELOPMENT and LIVE endpoints, then anything but the intended TEST database. */
function checkKnownTargets(target: DatabaseTarget): void {
  const protectedHosts = Object.values(KNOWN_PROTECTED_DATABASE_HOSTS);
  if (protectedHosts.includes(target.host)) {
    throw new UnsafeTestDatabaseError("the target is a protected Krickbuzz database (development or live).");
  }
  if (target.host !== INTENDED_TEST_DATABASE.host || target.database !== INTENDED_TEST_DATABASE.database) {
    throw new UnsafeTestDatabaseError("the target is not the intended Krickbuzz test database.");
  }
}

export class UnsafeTestDatabaseError extends Error {
  constructor(reason: string) {
    super(`Refusing to run integration tests: ${reason}`);
    this.name = "UnsafeTestDatabaseError";
  }
}

/** A hostname as the guard compares it: trimmed, lower-cased, without Neon's "-pooler" suffix. */
export function normalizeHost(host: string): string {
  return host.trim().toLowerCase().replace(/-pooler(?=\.)/, "");
}

/** The raw values of the host allowlist, as configured (undefined = not set). */
export interface TestHostPolicy {
  /** TEST_DATABASE_EXPECTED_HOST: the one hostname the test database may be on. */
  expectedHost: string | undefined;
  /** TEST_DATABASE_PROTECTED_HOSTS: comma-separated development and production hostnames. */
  protectedHosts: string | undefined;
}

/** Reads the host allowlist from an environment-like record (process.env or a parsed .env.test). */
export function readTestHostPolicy(source: Record<string, string | undefined>): TestHostPolicy {
  return { expectedHost: source.TEST_DATABASE_EXPECTED_HOST, protectedHosts: source.TEST_DATABASE_PROTECTED_HOSTS };
}

/** A bare hostname: no scheme, credentials, port, path or whitespace inside. */
function isBareHostname(value: string): boolean {
  return /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/i.test(value);
}

function checkHosts(target: DatabaseTarget, policy: TestHostPolicy, protectedUrls: ReadonlyArray<string | undefined>): void {
  const expectedRaw = policy.expectedHost?.trim() ?? "";
  if (expectedRaw === "") {
    throw new UnsafeTestDatabaseError(
      "TEST_DATABASE_EXPECTED_HOST is not set. Set it in server/.env.test to the hostname of the dedicated test database.",
    );
  }
  if (!isBareHostname(expectedRaw)) {
    throw new UnsafeTestDatabaseError("TEST_DATABASE_EXPECTED_HOST must be a bare hostname (no scheme, credentials, port or path).");
  }
  const protectedList = (policy.protectedHosts ?? "")
    .split(",")
    .map((host) => host.trim())
    .filter((host) => host.length > 0);
  if (protectedList.length === 0) {
    throw new UnsafeTestDatabaseError(
      "TEST_DATABASE_PROTECTED_HOSTS is not set. Set it in server/.env.test to the development and production database hostnames, comma-separated.",
    );
  }
  if (!protectedList.every(isBareHostname)) {
    throw new UnsafeTestDatabaseError("TEST_DATABASE_PROTECTED_HOSTS must list bare hostnames only (no scheme, credentials, port or path).");
  }

  const expected = normalizeHost(expectedRaw);
  const protectedHosts = new Set(protectedList.map(normalizeHost));
  for (const url of protectedUrls) {
    if (!url) continue;
    try {
      protectedHosts.add(parseDatabaseUrl(url).host);
    } catch {
      // An unparseable development URL names no host to protect.
    }
  }
  if (protectedHosts.has(expected)) {
    throw new UnsafeTestDatabaseError("TEST_DATABASE_EXPECTED_HOST is a protected (development or production) host.");
  }
  if (target.host !== expected) {
    throw new UnsafeTestDatabaseError("the test database URL's host does not match TEST_DATABASE_EXPECTED_HOST.");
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
  const host = normalizeHost(parsed.hostname);

  return { host, database };
}

/**
 * Throws unless `testUrl` points at a database whose name ends in "_test",
 * on exactly the host the allowlist declares as the test host (which must not
 * be a protected host), and which is not the same database as any of
 * `protectedUrls` (the development database). Fails closed when any required
 * value is missing.
 */
export function assertSafeTestDatabase(
  testUrl: string | undefined,
  protectedUrls: ReadonlyArray<string | undefined>,
  policy: TestHostPolicy,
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

  checkHosts(target, policy, protectedUrls);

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

  // Last, independent of every configured value: never DEVELOPMENT or LIVE, only TEST.
  checkKnownTargets(target);

  return target;
}

/** Reads a dotenv file without touching process.env. Missing file → {}. */
export function readEnvFile(path: string | URL): Record<string, string> {
  if (!existsSync(path)) return {};
  return parse(readFileSync(path));
}
