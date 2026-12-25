import { describe, expect, it } from "vitest";
import { EnvValidationError, parseEnv } from "../../src/config/env.schema.js";

const SECRET = "x".repeat(32);
const DB_URL = "postgresql://user:SuperSecretDbPass@db.example.com/app_db";

const valid = { DATABASE_URL: DB_URL, JWT_SECRET: SECRET };

function issuesFor(source: Record<string, string | undefined>): readonly string[] {
  try {
    parseEnv(source);
  } catch (error) {
    if (error instanceof EnvValidationError) return error.issues;
    throw error;
  }
  throw new Error("expected parseEnv to throw");
}

describe("parseEnv", () => {
  it("applies defaults for optional keys", () => {
    expect(parseEnv(valid)).toEqual({
      NODE_ENV: "development",
      PORT: 4000,
      DATABASE_URL: DB_URL,
      JWT_SECRET: SECRET,
      JWT_EXPIRES_IN: "1h",
      BCRYPT_ROUNDS: 12,
    });
  });

  it("treats empty strings as unset so defaults apply", () => {
    const env = parseEnv({ ...valid, PORT: "", JWT_EXPIRES_IN: "", BCRYPT_ROUNDS: "", NODE_ENV: "" });
    expect(env).toMatchObject({ PORT: 4000, JWT_EXPIRES_IN: "1h", BCRYPT_ROUNDS: 12, NODE_ENV: "development" });
  });

  it("coerces numeric strings and accepts explicit values", () => {
    const env = parseEnv({ ...valid, PORT: "5000", BCRYPT_ROUNDS: "10", JWT_EXPIRES_IN: "15m", NODE_ENV: "production" });
    expect(env).toMatchObject({ PORT: 5000, BCRYPT_ROUNDS: 10, JWT_EXPIRES_IN: "15m", NODE_ENV: "production" });
  });

  it("returns a frozen object", () => {
    expect(Object.isFrozen(parseEnv(valid))).toBe(true);
  });

  it("requires DATABASE_URL and JWT_SECRET", () => {
    const issues = issuesFor({});
    expect(issues).toContain("DATABASE_URL is required");
    expect(issues).toContain("JWT_SECRET is required");
  });

  it("rejects a JWT_SECRET shorter than 32 characters", () => {
    expect(issuesFor({ ...valid, JWT_SECRET: "x".repeat(31) })).toEqual([
      "JWT_SECRET must be at least 32 characters",
    ]);
  });

  it("rejects a non-postgres DATABASE_URL", () => {
    expect(issuesFor({ ...valid, DATABASE_URL: "mysql://u:p@h/db" })).toEqual([
      "DATABASE_URL must be a valid postgresql:// connection string",
    ]);
    expect(issuesFor({ ...valid, DATABASE_URL: "not a url" })).toHaveLength(1);
  });

  it.each(["9", "16", "12.5", "abc"])("rejects BCRYPT_ROUNDS=%s", (rounds) => {
    expect(issuesFor({ ...valid, BCRYPT_ROUNDS: rounds })[0]).toMatch(/^BCRYPT_ROUNDS /);
  });

  it.each(["0", "65536", "80.5", "http"])("rejects PORT=%s", (port) => {
    expect(issuesFor({ ...valid, PORT: port })[0]).toMatch(/^PORT /);
  });

  it.each(["1hour", "0h", "60", "-1h"])("rejects JWT_EXPIRES_IN=%s", (value) => {
    expect(issuesFor({ ...valid, JWT_EXPIRES_IN: value })[0]).toMatch(/^JWT_EXPIRES_IN /);
  });

  it("rejects an unknown NODE_ENV", () => {
    expect(issuesFor({ ...valid, NODE_ENV: "staging" })[0]).toMatch(/^NODE_ENV must be one of/);
  });

  it("never includes secret values in error messages", () => {
    const badSecret = "short-but-SENSITIVE";
    const badUrl = "mysql://user:SuperSecretDbPass@db.example.com/app_db";
    let message = "";
    try {
      parseEnv({ DATABASE_URL: badUrl, JWT_SECRET: badSecret });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain("Invalid environment configuration");
    expect(message).not.toContain(badSecret);
    expect(message).not.toContain("SuperSecretDbPass");
    expect(message).not.toContain("db.example.com");
  });
});
