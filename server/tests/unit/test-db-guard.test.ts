import { describe, expect, it } from "vitest";
import {
  assertSafeTestDatabase,
  parseDatabaseUrl,
  UnsafeTestDatabaseError,
} from "../support/test-db-guard.js";

const DEV_URL =
  "postgresql://owner:s3cretPass@ep-demo-123-pooler.ap-southeast-1.aws.neon.tech/neondb?sslmode=require";
const TEST_URL =
  "postgresql://owner:s3cretPass@ep-demo-123-pooler.ap-southeast-1.aws.neon.tech/krikbuzz_test?sslmode=require";

describe("parseDatabaseUrl", () => {
  it("extracts host and database, normalising Neon's -pooler host", () => {
    expect(parseDatabaseUrl(TEST_URL)).toEqual({
      host: "ep-demo-123.ap-southeast-1.aws.neon.tech",
      database: "krikbuzz_test",
    });
  });

  it("rejects non-URLs, non-postgres protocols and missing database names", () => {
    expect(() => parseDatabaseUrl("not a url")).toThrow(UnsafeTestDatabaseError);
    expect(() => parseDatabaseUrl("mysql://u:p@h/krikbuzz_test")).toThrow(/postgresql/);
    expect(() => parseDatabaseUrl("postgresql://u:p@h/")).toThrow(/does not name a database/);
  });
});

describe("assertSafeTestDatabase", () => {
  it("accepts a *_test database that differs from development", () => {
    expect(assertSafeTestDatabase(TEST_URL, [DEV_URL]).database).toBe("krikbuzz_test");
  });

  it("refuses when no test URL is configured", () => {
    expect(() => assertSafeTestDatabase(undefined, [DEV_URL])).toThrow(/server\/\.env\.test/);
    expect(() => assertSafeTestDatabase("", [DEV_URL])).toThrow(UnsafeTestDatabaseError);
  });

  it("refuses a database whose name does not end in _test", () => {
    expect(() => assertSafeTestDatabase(DEV_URL, [])).toThrow(/"neondb" does not end in "_test"/);
    expect(() =>
      assertSafeTestDatabase(TEST_URL.replace("krikbuzz_test", "krikbuzz_testing"), []),
    ).toThrow(UnsafeTestDatabaseError);
  });

  it("refuses when the test URL is identical to the development URL", () => {
    expect(() => assertSafeTestDatabase(TEST_URL, [TEST_URL])).toThrow(/identical/);
  });

  it("refuses the same database reached via pooled vs direct host", () => {
    const directDev = TEST_URL.replace("-pooler", "");
    expect(() => assertSafeTestDatabase(TEST_URL, [directDev])).toThrow(/is the development database/);
  });

  it("never includes credentials in its error messages", () => {
    const attempts = [
      () => assertSafeTestDatabase(DEV_URL, []),
      () => assertSafeTestDatabase(TEST_URL, [TEST_URL]),
      () => assertSafeTestDatabase(TEST_URL, [TEST_URL.replace("-pooler", "")]),
    ];
    for (const attempt of attempts) {
      expect(attempt).toThrow(UnsafeTestDatabaseError);
      try {
        attempt();
      } catch (error) {
        expect((error as Error).message).not.toContain("s3cretPass");
        expect((error as Error).message).not.toContain("owner:");
      }
    }
  });
});
