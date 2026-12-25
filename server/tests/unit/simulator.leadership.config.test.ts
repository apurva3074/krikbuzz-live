import { describe, expect, it } from "vitest";
import {
  resolveDirectDatabaseUrl,
  SIMULATOR_LOCK_KEY,
  startSimulatorLeadership,
} from "../../src/modules/simulator/simulator.leadership.js";

const DIRECT = "postgresql://user:secret@ep-quiet-1234.eu-central-1.aws.neon.tech/neondb?sslmode=require";
const POOLED = "postgresql://user:secret@ep-quiet-1234-pooler.eu-central-1.aws.neon.tech/neondb?sslmode=require";

describe("resolveDirectDatabaseUrl", () => {
  it("accepts a direct postgres URL", () => {
    expect(resolveDirectDatabaseUrl(DIRECT)).toEqual({ ok: true, url: DIRECT });
    expect(resolveDirectDatabaseUrl("postgres://u:p@localhost:5432/db_test").ok).toBe(true);
  });

  it.each([
    ["missing", undefined, /not set/],
    ["empty", "", /not set/],
    ["blank", "   ", /not set/],
    ["not a URL", "not a url", /not a valid URL/],
    ["another protocol", "mysql://u:p@host/db", /postgresql:\/\//],
    ["a pooled host", POOLED, /pooled host/],
    ["a pooled host in upper case", POOLED.replace("-pooler", "-POOLER"), /pooled host/],
  ])("rejects %s", (_label, value, reason) => {
    const result = resolveDirectDatabaseUrl(value);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toMatch(reason);
      expect(result.reason).not.toContain("secret");
    }
  });
});

describe("startSimulatorLeadership", () => {
  it.each([
    ["missing", undefined],
    ["pooled", POOLED],
  ])("logs a clear error, never the URL, and returns null for a %s URL", (_label, url) => {
    const lines: string[] = [];
    expect(startSimulatorLeadership({ directDatabaseUrl: url, onLeader: async () => {}, log: (l) => lines.push(l) })).toBeNull();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/ERROR: DIRECT_DATABASE_URL .*NOT started; the HTTP server keeps running/);
    expect(lines[0]).not.toContain("secret");
    expect(lines[0]).not.toContain("neon.tech");
  });
});

describe("SIMULATOR_LOCK_KEY", () => {
  it('is the fixed ASCII key "KRKBZSIM" and fits a signed bigint', () => {
    expect(Buffer.from(SIMULATOR_LOCK_KEY.toString(16), "hex").toString("ascii")).toBe("KRKBZSIM");
    expect(SIMULATOR_LOCK_KEY < 2n ** 63n).toBe(true);
  });
});
