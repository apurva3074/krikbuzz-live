import { describe, expect, it } from "vitest";
import { describePool, resolvePool } from "../../src/lib/databasePool.js";

const URL_WITH_SECRETS = "postgresql://app_user:SuperSecretPass@db-host.example.com/app_db?sslmode=require&channel_binding=require";
const params = (url: string) => Object.fromEntries(new URL(url).searchParams);

describe("resolvePool", () => {
  it("adds the configured pool size and timeout, keeping the other parameters", () => {
    const pool = resolvePool(URL_WITH_SECRETS, { connectionLimit: 10, poolTimeoutSeconds: 10 });
    expect(params(pool.url)).toEqual({ sslmode: "require", channel_binding: "require", connection_limit: "10", pool_timeout: "10" });
    expect(pool).toMatchObject({ connectionLimit: 10, poolTimeoutSeconds: 10, connectionLimitFromUrl: false, poolTimeoutFromUrl: false });
    const parsed = new URL(pool.url);
    expect([parsed.username, parsed.password, parsed.hostname, parsed.pathname]).toEqual(["app_user", "SuperSecretPass", "db-host.example.com", "/app_db"]);
  });

  it("lets connection_limit and pool_timeout already in the URL take precedence", () => {
    const pool = resolvePool(`${URL_WITH_SECRETS}&connection_limit=25&pool_timeout=30`, { connectionLimit: 10, poolTimeoutSeconds: 10 });
    expect(params(pool.url)).toMatchObject({ connection_limit: "25", pool_timeout: "30" });
    expect(pool).toMatchObject({ connectionLimit: 25, poolTimeoutSeconds: 30, connectionLimitFromUrl: true, poolTimeoutFromUrl: true });
  });

  it("can take only one of the two from the URL", () => {
    const pool = resolvePool(`${URL_WITH_SECRETS}&pool_timeout=5`, { connectionLimit: 7, poolTimeoutSeconds: 10 });
    expect(pool).toMatchObject({ connectionLimit: 7, poolTimeoutSeconds: 5, connectionLimitFromUrl: false, poolTimeoutFromUrl: true });
  });

  it("always uses the configured size for a fixed-size pool, while a URL timeout still applies", () => {
    const pool = resolvePool(`${URL_WITH_SECRETS}&connection_limit=50&pool_timeout=20`, { connectionLimit: 3, poolTimeoutSeconds: 10, fixedSize: true });
    expect(params(pool.url)).toMatchObject({ connection_limit: "3", pool_timeout: "20" });
    expect(pool).toMatchObject({ connectionLimit: 3, connectionLimitFromUrl: false, poolTimeoutSeconds: 20, poolTimeoutFromUrl: true });
  });

  it("reports a URL value that is not a positive integer as unknown, leaving it to Prisma", () => {
    const pool = resolvePool(`${URL_WITH_SECRETS}&connection_limit=lots`, { connectionLimit: 10, poolTimeoutSeconds: 10 });
    expect(params(pool.url).connection_limit).toBe("lots");
    expect(pool.connectionLimit).toBeNull();
  });
});

describe("describePool", () => {
  it("states the sizes and their sources, never the URL, host or credentials", () => {
    const fromConfig = describePool("main", resolvePool(URL_WITH_SECRETS, { connectionLimit: 10, poolTimeoutSeconds: 10 }));
    expect(fromConfig).toBe("main pool: 10 connections (from configuration), 10 s acquire timeout (from configuration)");
    const fromUrl = describePool("main", resolvePool(`${URL_WITH_SECRETS}&connection_limit=lots&pool_timeout=30`, { connectionLimit: 10, poolTimeoutSeconds: 10 }));
    expect(fromUrl).toBe("main pool: an unparsed number of connections (from DATABASE_URL), 30 s acquire timeout (from DATABASE_URL)");
    for (const line of [fromConfig, fromUrl]) {
      for (const secret of ["app_user", "SuperSecretPass", "db-host", "app_db", "postgresql://", "sslmode"]) expect(line).not.toContain(secret);
    }
  });
});
