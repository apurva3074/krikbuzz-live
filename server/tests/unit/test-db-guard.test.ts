import { describe, expect, it } from "vitest";
import {
  assertSafeTestDatabase,
  normalizeHost,
  parseDatabaseUrl,
  readTestHostPolicy,
  type TestHostPolicy,
  UnsafeTestDatabaseError,
  INTENDED_TEST_DATABASE,
  KNOWN_PROTECTED_DATABASE_HOSTS,
} from "../support/test-db-guard.js";

// Separate Neon branches: each branch's compute has its own endpoint hostname.
// The real Krickbuzz endpoints (hostnames only): the guard pins them in code.
const TEST_HOST = "ep-muddy-bonus-bigzgpqg.c-5.ap-southeast-1.aws.neon.tech";
const DEV_HOST = "ep-summer-mountain-bihe5adu.c-5.ap-southeast-1.aws.neon.tech";
const PROD_HOST = "ep-dark-scene-bs3idfix.c-7.ap-southeast-1.aws.neon.tech";
const pooled = (host: string) => host.replace(".", "-pooler.");

const DEV_URL = `postgresql://owner:s3cretPass@${pooled(DEV_HOST)}/neondb?sslmode=require`;
const DEV_DIRECT_URL = `postgresql://owner:s3cretPass@${DEV_HOST}/neondb?sslmode=require`;
const TEST_URL = `postgresql://owner:s3cretPass@${pooled(TEST_HOST)}/krikbuzz_test?sslmode=require`;
const TEST_DIRECT_URL = `postgresql://owner:s3cretPass@${TEST_HOST}/krikbuzz_test?sslmode=require`;

const POLICY: TestHostPolicy = { expectedHost: TEST_HOST, protectedHosts: `${DEV_HOST},${PROD_HOST}` };

describe("parseDatabaseUrl", () => {
  it("extracts host and database, normalising Neon's -pooler host", () => {
    expect(parseDatabaseUrl(TEST_URL)).toEqual({ host: TEST_HOST, database: "krikbuzz_test" });
  });

  it("rejects non-URLs, non-postgres protocols and missing database names", () => {
    expect(() => parseDatabaseUrl("not a url")).toThrow(UnsafeTestDatabaseError);
    expect(() => parseDatabaseUrl("mysql://u:p@h/krikbuzz_test")).toThrow(/postgresql/);
    expect(() => parseDatabaseUrl("postgresql://u:p@h/")).toThrow(/does not name a database/);
  });
});

describe("normalizeHost and readTestHostPolicy", () => {
  it("compares hosts case-insensitively and without Neon's -pooler suffix", () => {
    expect(normalizeHost(` ${pooled(TEST_HOST).toUpperCase()} `)).toBe(TEST_HOST);
  });

  it("reads the two allowlist variables and nothing else", () => {
    expect(readTestHostPolicy({ TEST_DATABASE_EXPECTED_HOST: "a", TEST_DATABASE_PROTECTED_HOSTS: "b,c", DATABASE_URL: "x" })).toEqual({
      expectedHost: "a",
      protectedHosts: "b,c",
    });
    expect(readTestHostPolicy({})).toEqual({ expectedHost: undefined, protectedHosts: undefined });
  });
});

describe("assertSafeTestDatabase", () => {
  it("accepts a *_test database on the expected host, pooled or direct", () => {
    expect(assertSafeTestDatabase(TEST_URL, [DEV_URL, DEV_DIRECT_URL], POLICY).database).toBe("krikbuzz_test");
    expect(assertSafeTestDatabase(TEST_DIRECT_URL, [DEV_URL], POLICY).host).toBe(TEST_HOST);
    // The expected host may itself be given in its pooled form or in another case.
    expect(assertSafeTestDatabase(TEST_URL, [DEV_URL], { ...POLICY, expectedHost: pooled(TEST_HOST).toUpperCase() }).host).toBe(TEST_HOST);
  });

  it("refuses when no test URL is configured", () => {
    expect(() => assertSafeTestDatabase(undefined, [DEV_URL], POLICY)).toThrow(/server\/\.env\.test/);
    expect(() => assertSafeTestDatabase("", [DEV_URL], POLICY)).toThrow(UnsafeTestDatabaseError);
  });

  it("refuses a database whose name does not end in _test", () => {
    expect(() => assertSafeTestDatabase(TEST_URL.replace("krikbuzz_test", "neondb"), [], POLICY)).toThrow(/"neondb" does not end in "_test"/);
    expect(() => assertSafeTestDatabase(TEST_URL.replace("krikbuzz_test", "krikbuzz_testing"), [], POLICY)).toThrow(UnsafeTestDatabaseError);
  });

  describe("host allowlist (fails closed)", () => {
    it("refuses when TEST_DATABASE_EXPECTED_HOST is missing or blank", () => {
      for (const expectedHost of [undefined, "", "   "]) {
        expect(() => assertSafeTestDatabase(TEST_URL, [DEV_URL], { ...POLICY, expectedHost })).toThrow(/TEST_DATABASE_EXPECTED_HOST is not set/);
      }
    });

    it("refuses when TEST_DATABASE_PROTECTED_HOSTS is missing or lists nothing", () => {
      for (const protectedHosts of [undefined, "", " , , "]) {
        expect(() => assertSafeTestDatabase(TEST_URL, [DEV_URL], { ...POLICY, protectedHosts })).toThrow(/TEST_DATABASE_PROTECTED_HOSTS is not set/);
      }
    });

    it("refuses a target on any host other than the expected one", () => {
      const elsewhere = TEST_URL.replace(pooled(TEST_HOST), "ep-other-999.ap-southeast-1.aws.neon.tech");
      expect(() => assertSafeTestDatabase(elsewhere, [DEV_URL], POLICY)).toThrow(/does not match TEST_DATABASE_EXPECTED_HOST/);
    });

    it("refuses a *_test database that lives on the development host (same branch)", () => {
      const onDevHost = DEV_URL.replace("/neondb", "/krikbuzz_test");
      expect(() => assertSafeTestDatabase(onDevHost, [DEV_URL], POLICY)).toThrow(UnsafeTestDatabaseError);
      expect(() => assertSafeTestDatabase(onDevHost, [DEV_URL], { ...POLICY, expectedHost: DEV_HOST })).toThrow(/is a protected/);
    });

    it("refuses when the expected host is a declared production or development host", () => {
      const onProd = TEST_URL.replace(pooled(TEST_HOST), PROD_HOST);
      expect(() => assertSafeTestDatabase(onProd, [], { ...POLICY, expectedHost: PROD_HOST })).toThrow(/is a protected/);
      expect(() => assertSafeTestDatabase(TEST_URL, [], { ...POLICY, protectedHosts: `${PROD_HOST},${pooled(TEST_HOST)}` })).toThrow(
        /is a protected/,
      );
    });

    it("protects the hosts of the local development URLs even when they are missing from the list", () => {
      const onDevHost = TEST_URL.replace(pooled(TEST_HOST), DEV_HOST);
      const prodOnly = { expectedHost: DEV_HOST, protectedHosts: PROD_HOST };
      expect(() => assertSafeTestDatabase(onDevHost, [DEV_DIRECT_URL], prodOnly)).toThrow(/is a protected/);
    });

    it("refuses an allowlist value that is not a bare hostname (e.g. a pasted connection string)", () => {
      expect(() => assertSafeTestDatabase(TEST_URL, [DEV_URL], { ...POLICY, expectedHost: TEST_URL })).toThrow(/bare hostname/);
      expect(() => assertSafeTestDatabase(TEST_URL, [DEV_URL], { ...POLICY, expectedHost: `${TEST_HOST}:5432` })).toThrow(/bare hostname/);
      expect(() => assertSafeTestDatabase(TEST_URL, [DEV_URL], { ...POLICY, protectedHosts: `${DEV_HOST},https://${PROD_HOST}` })).toThrow(
        /bare hostnames only/,
      );
    });
  });

  it("refuses when the test URL is identical to the development URL", () => {
    expect(() => assertSafeTestDatabase(TEST_URL, [TEST_URL], POLICY)).toThrow(UnsafeTestDatabaseError);
  });

  it("refuses the same database reached via pooled vs direct host", () => {
    expect(() => assertSafeTestDatabase(TEST_URL, [TEST_DIRECT_URL], POLICY)).toThrow(UnsafeTestDatabaseError);
  });

  it("never includes credentials or hostnames in its error messages", () => {
    const attempts = [
      () => assertSafeTestDatabase(TEST_URL.replace("krikbuzz_test", "neondb"), [], POLICY),
      () => assertSafeTestDatabase(TEST_URL, [TEST_URL], POLICY),
      () => assertSafeTestDatabase(TEST_URL, [DEV_URL], { ...POLICY, expectedHost: undefined }),
      () => assertSafeTestDatabase(TEST_URL, [DEV_URL], { ...POLICY, expectedHost: TEST_URL }),
      () => assertSafeTestDatabase(TEST_URL.replace(pooled(TEST_HOST), "ep-other-999.aws.neon.tech"), [DEV_URL], POLICY),
      () => assertSafeTestDatabase(TEST_URL, [], { ...POLICY, expectedHost: PROD_HOST }),
    ];
    for (const attempt of attempts) {
      expect(attempt).toThrow(UnsafeTestDatabaseError);
      try {
        attempt();
      } catch (error) {
        const message = (error as Error).message;
        expect(message).not.toContain("s3cretPass");
        expect(message).not.toContain("owner:");
        expect(message).not.toMatch(/ep-(test|dev|prod|other)/);
      }
    }
  });
});

describe("code-pinned Krickbuzz targets (independent of every configured value)", () => {
  const url = (host: string, database: string) => `postgresql://owner:s3cretPass@${host}/${database}?sslmode=require`;
  /** A policy that (wrongly) expects `host` and protects nothing relevant. */
  const misconfigured = (host: string): TestHostPolicy => ({ expectedHost: host, protectedHosts: "ep-unrelated-1.aws.neon.tech" });

  it("pins exactly the TEST endpoint and krikbuzz_test", () => {
    expect(INTENDED_TEST_DATABASE).toEqual({ host: TEST_HOST, database: "krikbuzz_test" });
    expect(Object.values(KNOWN_PROTECTED_DATABASE_HOSTS).sort()).toEqual([DEV_HOST, PROD_HOST].sort());
  });

  it("accepts TEST, pooled and direct", () => {
    for (const host of [pooled(TEST_HOST), TEST_HOST]) {
      expect(assertSafeTestDatabase(url(host, "krikbuzz_test"), [], POLICY)).toEqual({ host: TEST_HOST, database: "krikbuzz_test" });
    }
  });

  it.each([
    ["DEVELOPMENT pooled", pooled(DEV_HOST), "krikbuzz_test"],
    ["DEVELOPMENT direct", DEV_HOST, "krikbuzz_test"],
    ["LIVE pooled", pooled(PROD_HOST), "neondb_test"],
    ["LIVE direct", PROD_HOST, "neondb_test"],
  ])("rejects %s even when the configuration expects it and does not protect it", (_label, host, database) => {
    expect(() => assertSafeTestDatabase(url(host, database), [], misconfigured(host))).toThrow(
      /protected Krickbuzz database \(development or live\)/,
    );
  });

  it("rejects LIVE's own database name and DEVELOPMENT's look-alike name", () => {
    expect(() => assertSafeTestDatabase(url(PROD_HOST, "neondb"), [], misconfigured(PROD_HOST))).toThrow(UnsafeTestDatabaseError);
    expect(() => assertSafeTestDatabase(url(DEV_HOST, "krikbuzz_test"), [], POLICY)).toThrow(UnsafeTestDatabaseError);
  });

  it("rejects any other database on the TEST host, and any other host the configuration might allow", () => {
    expect(() => assertSafeTestDatabase(url(TEST_HOST, "other_test"), [], POLICY)).toThrow(/not the intended Krickbuzz test database/);
    const stray = "ep-stray-777.c-5.ap-southeast-1.aws.neon.tech";
    expect(() => assertSafeTestDatabase(url(stray, "krikbuzz_test"), [], misconfigured(stray))).toThrow(/not the intended Krickbuzz test database/);
  });

  it("names neither hosts nor credentials in these errors", () => {
    for (const host of [DEV_HOST, PROD_HOST]) {
      try {
        assertSafeTestDatabase(url(host, "krikbuzz_test"), [], misconfigured(host));
      } catch (error) {
        const message = (error as Error).message;
        expect(message).not.toContain(host.split(".")[0]);
        expect(message).not.toContain("s3cretPass");
        expect(message).not.toContain("owner");
      }
    }
  });
});
