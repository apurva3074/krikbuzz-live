import { describe, expect, it } from "vitest";
import { EnvValidationError, parseEnv } from "../../src/config/env.schema.js";
import { DEFAULT_FEED_LIMITS } from "../../src/modules/realtime/realtime.feed.js";
import { DEFAULT_GATEWAY_LIMITS } from "../../src/modules/realtime/realtime.gateway.js";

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
      JWT_EXPIRES_IN: "24h",
      BCRYPT_ROUNDS: 12,
      LOGIN_MAX_FAILURES_PER_EMAIL_AND_IP: 5,
      LOGIN_MAX_FAILURES_PER_IP: 100,
      LOGIN_MAX_FAILURES_PER_EMAIL: 50,
      LOGIN_FAILURE_WINDOW_SECONDS: 900,
      WS_MAX_CONNECTIONS: 1000,
      WS_MAX_UNAUTHENTICATED: 1000,
      WS_MAX_CONNECTIONS_PER_USER: 5,
      WS_MAX_CONNECTIONS_PER_IP: 500,
      WS_MAX_UNAUTHENTICATED_PER_IP: 500,
      WS_MAX_UPGRADES_PER_IP_PER_MINUTE: 100,
      WS_TRUSTED_PROXY_HOPS: 0,
      WS_MAX_RECOVERY_BACKLOG: 1000,
      WS_MAX_CONCURRENT_DB_READS: 8,
      WS_MAX_DB_READ_WAITERS: 64,
      HTTP_MAX_CONCURRENT_BALL_HISTORY_READS: 4,
      DATABASE_POOL_SIZE: 10,
      DATABASE_POOL_TIMEOUT_SECONDS: 10,
      SIMULATOR_DATABASE_POOL_SIZE: 3,
      AI_MODEL: "claude-opus-5-6",
      GROQ_MODEL: "openai/gpt-oss-20b",
      GEMINI_MODEL: "gemini-3.5-flash-lite",
      AI_TIMEOUT_MS: 20_000,
      AI_MAX_RETRIES: 2,
      AI_MODERATION_DEADLINE_MS: 10_000,
      COMMENTARY_BALLS: "key",
    });
  });

  it("treats empty strings as unset so defaults apply", () => {
    const env = parseEnv({ ...valid, PORT: "", JWT_EXPIRES_IN: "", BCRYPT_ROUNDS: "", NODE_ENV: "" });
    expect(env).toMatchObject({ PORT: 4000, JWT_EXPIRES_IN: "24h", BCRYPT_ROUNDS: 12, NODE_ENV: "development" });
  });

  it.each(["LOGIN_MAX_FAILURES_PER_EMAIL_AND_IP", "LOGIN_MAX_FAILURES_PER_IP", "LOGIN_MAX_FAILURES_PER_EMAIL"])(
    "accepts and range-checks %s",
    (key) => {
      expect(parseEnv({ ...valid, [key]: "7" })).toMatchObject({ [key]: 7 });
      expect(issuesFor({ ...valid, [key]: "0" })[0]).toMatch(new RegExp(`^${key} must be between 1 and`));
    },
  );

  it("range-checks LOGIN_FAILURE_WINDOW_SECONDS", () => {
    expect(parseEnv({ ...valid, LOGIN_FAILURE_WINDOW_SECONDS: "60" })).toMatchObject({ LOGIN_FAILURE_WINDOW_SECONDS: 60 });
    expect(issuesFor({ ...valid, LOGIN_FAILURE_WINDOW_SECONDS: "5" })[0]).toBe("LOGIN_FAILURE_WINDOW_SECONDS must be between 10 and 86400");
  });

  it("coerces numeric strings and accepts explicit values", () => {
    const env = parseEnv({ ...valid, PORT: "5000", BCRYPT_ROUNDS: "10", JWT_EXPIRES_IN: "15m", NODE_ENV: "production", WS_ALLOWED_ORIGINS: "https://app.example.com" });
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

describe("parseEnv: WebSocket limits", () => {
  it("defaults to the gateway's own defaults", () => {
    const env = parseEnv(valid);
    expect({
      maxConnections: env.WS_MAX_CONNECTIONS,
      maxUnauthenticated: env.WS_MAX_UNAUTHENTICATED,
      maxConnectionsPerUser: env.WS_MAX_CONNECTIONS_PER_USER,
      maxConnectionsPerIp: env.WS_MAX_CONNECTIONS_PER_IP,
      maxUnauthenticatedPerIp: env.WS_MAX_UNAUTHENTICATED_PER_IP,
      maxUpgradesPerIpPerMinute: env.WS_MAX_UPGRADES_PER_IP_PER_MINUTE,
    }).toEqual({
      maxConnections: DEFAULT_GATEWAY_LIMITS.maxConnections,
      maxUnauthenticated: DEFAULT_GATEWAY_LIMITS.maxUnauthenticated,
      maxConnectionsPerUser: DEFAULT_GATEWAY_LIMITS.maxConnectionsPerUser,
      maxConnectionsPerIp: DEFAULT_GATEWAY_LIMITS.maxConnectionsPerIp,
      maxUnauthenticatedPerIp: DEFAULT_GATEWAY_LIMITS.maxUnauthenticatedPerIp,
      maxUpgradesPerIpPerMinute: DEFAULT_GATEWAY_LIMITS.maxUpgradesPerIpPerMinute,
    });
    expect(env.WS_TRUSTED_PROXY_HOPS).toBe(0);
  });

  it("accepts explicit values and treats empty strings as unset", () => {
    const env = parseEnv({
      ...valid,
      WS_MAX_CONNECTIONS: "5000",
      WS_MAX_UNAUTHENTICATED: "500",
      WS_MAX_CONNECTIONS_PER_USER: "3",
      WS_MAX_CONNECTIONS_PER_IP: "600",
      WS_MAX_UNAUTHENTICATED_PER_IP: "",
      WS_MAX_UPGRADES_PER_IP_PER_MINUTE: "120",
      WS_TRUSTED_PROXY_HOPS: "1",
    });
    expect(env).toMatchObject({
      WS_MAX_CONNECTIONS: 5000,
      WS_MAX_UNAUTHENTICATED: 500,
      WS_MAX_CONNECTIONS_PER_USER: 3,
      WS_MAX_CONNECTIONS_PER_IP: 600,
      WS_MAX_UNAUTHENTICATED_PER_IP: 500,
      WS_MAX_UPGRADES_PER_IP_PER_MINUTE: 120,
      WS_TRUSTED_PROXY_HOPS: 1,
    });
  });

  it("accepts the bounds", () => {
    expect(parseEnv({ ...valid, WS_TRUSTED_PROXY_HOPS: "10" }).WS_TRUSTED_PROXY_HOPS).toBe(10);
    const env = parseEnv({
      ...valid,
      WS_MAX_CONNECTIONS: "1",
      WS_MAX_UNAUTHENTICATED: "1",
      WS_MAX_CONNECTIONS_PER_USER: "1",
      WS_MAX_CONNECTIONS_PER_IP: "1",
      WS_MAX_UNAUTHENTICATED_PER_IP: "1",
      WS_MAX_UPGRADES_PER_IP_PER_MINUTE: "1",
    });
    expect(env.WS_MAX_CONNECTIONS).toBe(1);
  });

  it.each([
    ["WS_MAX_CONNECTIONS", "0"],
    ["WS_MAX_CONNECTIONS", "100001"],
    ["WS_MAX_UNAUTHENTICATED", "0"],
    ["WS_MAX_CONNECTIONS_PER_USER", "0"],
    ["WS_MAX_CONNECTIONS_PER_USER", "1001"],
    ["WS_MAX_CONNECTIONS_PER_IP", "-5"],
    ["WS_MAX_UNAUTHENTICATED_PER_IP", "2.5"],
    ["WS_MAX_UPGRADES_PER_IP_PER_MINUTE", "0"],
    ["WS_MAX_UPGRADES_PER_IP_PER_MINUTE", "10001"],
    ["WS_MAX_UPGRADES_PER_IP_PER_MINUTE", "many"],
    ["WS_TRUSTED_PROXY_HOPS", "-1"],
    ["WS_TRUSTED_PROXY_HOPS", "11"],
    ["WS_TRUSTED_PROXY_HOPS", "true"],
  ])("rejects %s=%s", (key, value) => {
    const issues = issuesFor({ ...valid, [key]: value });
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatch(new RegExp(`^${key} must `));
  });

  it.each<[string, Record<string, string>, string]>([
    ["unauthenticated above the total", { WS_MAX_CONNECTIONS: "50", WS_MAX_UNAUTHENTICATED: "51", WS_MAX_CONNECTIONS_PER_IP: "20", WS_MAX_UNAUTHENTICATED_PER_IP: "10" }, "WS_MAX_UNAUTHENTICATED must not exceed WS_MAX_CONNECTIONS"],
    ["per user above the total", { WS_MAX_CONNECTIONS: "50", WS_MAX_UNAUTHENTICATED: "50", WS_MAX_CONNECTIONS_PER_USER: "51", WS_MAX_CONNECTIONS_PER_IP: "20", WS_MAX_UNAUTHENTICATED_PER_IP: "10" }, "WS_MAX_CONNECTIONS_PER_USER must not exceed WS_MAX_CONNECTIONS"],
    ["per IP above the total", { WS_MAX_CONNECTIONS: "50", WS_MAX_UNAUTHENTICATED: "50", WS_MAX_CONNECTIONS_PER_IP: "51", WS_MAX_UNAUTHENTICATED_PER_IP: "10" }, "WS_MAX_CONNECTIONS_PER_IP must not exceed WS_MAX_CONNECTIONS"],
    ["unauthenticated per IP above per IP", { WS_MAX_CONNECTIONS_PER_IP: "5", WS_MAX_UNAUTHENTICATED_PER_IP: "6" }, "WS_MAX_UNAUTHENTICATED_PER_IP must not exceed WS_MAX_CONNECTIONS_PER_IP"],
    ["unauthenticated per IP above unauthenticated", { WS_MAX_UNAUTHENTICATED: "5", WS_MAX_UNAUTHENTICATED_PER_IP: "6", WS_MAX_CONNECTIONS_PER_IP: "20" }, "WS_MAX_UNAUTHENTICATED_PER_IP must not exceed WS_MAX_UNAUTHENTICATED"],
  ])("rejects %s", (_label, overrides, issue) => {
    expect(issuesFor({ ...valid, ...overrides })).toEqual([issue]);
  });

  it("checks the relations against the defaults of unset limits", () => {
    expect(issuesFor({ ...valid, WS_MAX_CONNECTIONS: "10" })).toEqual([
      "WS_MAX_UNAUTHENTICATED must not exceed WS_MAX_CONNECTIONS",
      "WS_MAX_CONNECTIONS_PER_IP must not exceed WS_MAX_CONNECTIONS",
    ]);
  });

  it("never includes the received value in error messages", () => {
    let message = "";
    try {
      parseEnv({ ...valid, WS_MAX_CONNECTIONS: "987654321", WS_TRUSTED_PROXY_HOPS: "424242" });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain("WS_MAX_CONNECTIONS");
    expect(message).not.toContain("987654321");
    expect(message).not.toContain("424242");
  });
});

describe("parseEnv: WebSocket recovery backlog and read admission", () => {
  it("defaults to the feed's own defaults", () => {
    const env = parseEnv(valid);
    expect({
      maxRecoveryBacklog: env.WS_MAX_RECOVERY_BACKLOG,
      maxConcurrentReads: env.WS_MAX_CONCURRENT_DB_READS,
      maxReadWaiters: env.WS_MAX_DB_READ_WAITERS,
    }).toEqual({
      maxRecoveryBacklog: DEFAULT_FEED_LIMITS.maxRecoveryBacklog,
      maxConcurrentReads: DEFAULT_FEED_LIMITS.maxConcurrentReads,
      maxReadWaiters: DEFAULT_FEED_LIMITS.maxReadWaiters,
    });
  });

  it("accepts explicit values, the bounds, and 0 waiters", () => {
    expect(parseEnv({ ...valid, WS_MAX_RECOVERY_BACKLOG: "250", WS_MAX_CONCURRENT_DB_READS: "4", WS_MAX_DB_READ_WAITERS: "0" })).toMatchObject({
      WS_MAX_RECOVERY_BACKLOG: 250,
      WS_MAX_CONCURRENT_DB_READS: 4,
      WS_MAX_DB_READ_WAITERS: 0,
    });
    expect(parseEnv({ ...valid, WS_MAX_RECOVERY_BACKLOG: "1", WS_MAX_CONCURRENT_DB_READS: "1" }).WS_MAX_RECOVERY_BACKLOG).toBe(1);
    expect(parseEnv({ ...valid, WS_MAX_RECOVERY_BACKLOG: "100000", WS_MAX_CONCURRENT_DB_READS: "1000", WS_MAX_DB_READ_WAITERS: "1000" }))
      .toMatchObject({ WS_MAX_RECOVERY_BACKLOG: 100_000, WS_MAX_CONCURRENT_DB_READS: 1_000 });
  });

  it("treats empty strings as unset", () => {
    expect(parseEnv({ ...valid, WS_MAX_RECOVERY_BACKLOG: "", WS_MAX_CONCURRENT_DB_READS: "", WS_MAX_DB_READ_WAITERS: "" })).toMatchObject({
      WS_MAX_RECOVERY_BACKLOG: 1000,
      WS_MAX_CONCURRENT_DB_READS: 8,
      WS_MAX_DB_READ_WAITERS: 64,
    });
  });

  it.each([
    ["WS_MAX_RECOVERY_BACKLOG", "0"],
    ["WS_MAX_RECOVERY_BACKLOG", "100001"],
    ["WS_MAX_RECOVERY_BACKLOG", "12.5"],
    ["WS_MAX_CONCURRENT_DB_READS", "0"],
    ["WS_MAX_CONCURRENT_DB_READS", "1001"],
    ["WS_MAX_DB_READ_WAITERS", "-1"],
    ["WS_MAX_DB_READ_WAITERS", "10001"],
    ["WS_MAX_DB_READ_WAITERS", "lots"],
  ])("rejects %s=%s", (key, value) => {
    const issues = issuesFor({ ...valid, [key]: value });
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatch(new RegExp(`^${key} must `));
  });

  it("keeps a small WS_MAX_CONNECTIONS valid with the default read limits", () => {
    // Replay limits above the connection limit are unreachable, not invalid.
    expect(parseEnv({ ...valid, WS_MAX_CONNECTIONS: "10", WS_MAX_UNAUTHENTICATED: "10", WS_MAX_CONNECTIONS_PER_IP: "10", WS_MAX_UNAUTHENTICATED_PER_IP: "10", WS_MAX_CONNECTIONS_PER_USER: "5" }))
      .toMatchObject({ WS_MAX_CONNECTIONS: 10, WS_MAX_CONCURRENT_DB_READS: 8, WS_MAX_DB_READ_WAITERS: 64 });
  });

  it("never includes the received value in error messages", () => {
    let message = "";
    try {
      parseEnv({ ...valid, WS_MAX_RECOVERY_BACKLOG: "7777777", WS_MAX_DB_READ_WAITERS: "-31337" });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain("WS_MAX_RECOVERY_BACKLOG");
    expect(message).not.toContain("7777777");
    expect(message).not.toContain("31337");
  });
});

describe("parseEnv: public WebSocket defaults and origins", () => {
  it("admits 50 simultaneous clients from one address by default", () => {
    const env = parseEnv(valid);
    expect(env.WS_MAX_CONNECTIONS_PER_IP).toBeGreaterThanOrEqual(50);
    expect(env.WS_MAX_UNAUTHENTICATED_PER_IP).toBeGreaterThanOrEqual(50);
    expect(env.WS_MAX_UNAUTHENTICATED).toBeGreaterThanOrEqual(50);
    // 50 initial upgrades plus 10 reconnects within a minute.
    expect(env.WS_MAX_UPGRADES_PER_IP_PER_MINUTE).toBeGreaterThanOrEqual(60);
    expect(env.WS_MAX_CONCURRENT_DB_READS + env.WS_MAX_DB_READ_WAITERS).toBeGreaterThanOrEqual(50); // 50 simultaneous snapshots
  });

  it("requires WS_ALLOWED_ORIGINS in production", () => {
    expect(issuesFor({ ...valid, NODE_ENV: "production" })).toEqual(["WS_ALLOWED_ORIGINS is required in production"]);
    expect(parseEnv({ ...valid, NODE_ENV: "production", WS_ALLOWED_ORIGINS: "https://app.example.com" }).WS_ALLOWED_ORIGINS).toEqual([
      "https://app.example.com",
    ]);
  });

  it("does not require WS_ALLOWED_ORIGINS outside production", () => {
    expect(parseEnv({ ...valid, NODE_ENV: "development" }).WS_ALLOWED_ORIGINS).toBeUndefined();
    expect(parseEnv({ ...valid, NODE_ENV: "test" }).WS_ALLOWED_ORIGINS).toBeUndefined();
  });

  it("no longer reads the removed WS_MAX_REPLAY_EVENTS (every reconnect is replayed in full)", () => {
    expect(parseEnv({ ...valid, WS_MAX_REPLAY_EVENTS: "10" })).not.toHaveProperty("WS_MAX_REPLAY_EVENTS");
  });

  it("bounds HTTP_MAX_CONCURRENT_BALL_HISTORY_READS to 1..100", () => {
    expect(parseEnv({ ...valid, HTTP_MAX_CONCURRENT_BALL_HISTORY_READS: "12" }).HTTP_MAX_CONCURRENT_BALL_HISTORY_READS).toBe(12);
    for (const value of ["0", "101", "2.5"]) {
      expect(issuesFor({ ...valid, HTTP_MAX_CONCURRENT_BALL_HISTORY_READS: value })[0]).toMatch(/^HTTP_MAX_CONCURRENT_BALL_HISTORY_READS must /);
    }
  });
});

describe("parseEnv: database pool", () => {
  it("defaults to 10 connections and a 10 s acquire timeout", () => {
    expect(parseEnv(valid)).toMatchObject({ DATABASE_POOL_SIZE: 10, DATABASE_POOL_TIMEOUT_SECONDS: 10 });
  });

  it("accepts explicit values and the bounds, and treats empty strings as unset", () => {
    expect(parseEnv({ ...valid, DATABASE_POOL_SIZE: "25", DATABASE_POOL_TIMEOUT_SECONDS: "30" })).toMatchObject({ DATABASE_POOL_SIZE: 25, DATABASE_POOL_TIMEOUT_SECONDS: 30 });
    expect(parseEnv({ ...valid, DATABASE_POOL_SIZE: "1", DATABASE_POOL_TIMEOUT_SECONDS: "1" })).toMatchObject({ DATABASE_POOL_SIZE: 1, DATABASE_POOL_TIMEOUT_SECONDS: 1 });
    expect(parseEnv({ ...valid, DATABASE_POOL_SIZE: "100", DATABASE_POOL_TIMEOUT_SECONDS: "120" })).toMatchObject({ DATABASE_POOL_SIZE: 100, DATABASE_POOL_TIMEOUT_SECONDS: 120 });
    expect(parseEnv({ ...valid, DATABASE_POOL_SIZE: "", DATABASE_POOL_TIMEOUT_SECONDS: "" })).toMatchObject({ DATABASE_POOL_SIZE: 10, DATABASE_POOL_TIMEOUT_SECONDS: 10 });
  });

  it.each([
    ["DATABASE_POOL_SIZE", "0"],
    ["DATABASE_POOL_SIZE", "101"],
    ["DATABASE_POOL_SIZE", "2.5"],
    ["DATABASE_POOL_TIMEOUT_SECONDS", "0"],
    ["DATABASE_POOL_TIMEOUT_SECONDS", "121"],
    ["DATABASE_POOL_TIMEOUT_SECONDS", "soon"],
  ])("rejects %s=%s", (key, value) => {
    const issues = issuesFor({ ...valid, [key]: value });
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatch(new RegExp(`^${key} must `));
  });

  it("never includes the received value in error messages", () => {
    const message = issuesFor({ ...valid, DATABASE_POOL_SIZE: "4242", DATABASE_POOL_TIMEOUT_SECONDS: "-9876" }).join("\n");
    expect(message).toContain("DATABASE_POOL_SIZE");
    expect(message).not.toContain("4242");
    expect(message).not.toContain("9876");
  });
});

describe("parseEnv: simulator database pool", () => {
  it("defaults to 3 connections and accepts 1-20", () => {
    expect(parseEnv(valid).SIMULATOR_DATABASE_POOL_SIZE).toBe(3);
    expect(parseEnv({ ...valid, SIMULATOR_DATABASE_POOL_SIZE: "1" }).SIMULATOR_DATABASE_POOL_SIZE).toBe(1);
    expect(parseEnv({ ...valid, SIMULATOR_DATABASE_POOL_SIZE: "20" }).SIMULATOR_DATABASE_POOL_SIZE).toBe(20);
    expect(parseEnv({ ...valid, SIMULATOR_DATABASE_POOL_SIZE: "" }).SIMULATOR_DATABASE_POOL_SIZE).toBe(3);
  });

  it.each(["0", "21", "1.5", "three"])("rejects SIMULATOR_DATABASE_POOL_SIZE=%s", (value) => {
    const issues = issuesFor({ ...valid, SIMULATOR_DATABASE_POOL_SIZE: value });
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatch(/^SIMULATOR_DATABASE_POOL_SIZE must /);
  });
});
