/**
 * Prisma connection-pool settings, applied to a database URL as Prisma's
 * `connection_limit` and `pool_timeout` parameters (Prisma 6 reads its pool
 * configuration from the URL).
 *
 * Precedence: a parameter already present in the URL wins over the
 * configured value, unless the pool is `fixedSize` (its connection_limit is
 * always the configured one, e.g. the simulator's dedicated pool must not
 * inherit a large limit meant for the main pool).
 *
 * Pure: never logs. describePool() reports sizes and where they came from,
 * never the URL, its host or its credentials.
 */

export interface PoolSettings {
  /** Connections in the pool (Prisma connection_limit). */
  connectionLimit: number;
  /** Seconds a query may wait for a free connection (Prisma pool_timeout). */
  poolTimeoutSeconds: number;
  /** When true, the URL's own connection_limit is replaced by connectionLimit. */
  fixedSize?: boolean;
}

export interface ResolvedPool {
  /** The URL to hand to PrismaClient. Never log it. */
  readonly url: string;
  /** The effective pool size, or null when the URL holds a value that is not a positive integer. */
  readonly connectionLimit: number | null;
  readonly poolTimeoutSeconds: number | null;
  readonly connectionLimitFromUrl: boolean;
  readonly poolTimeoutFromUrl: boolean;
}

const positiveInteger = (value: string | null): number | null => {
  if (value === null || !/^[0-9]+$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
};

export function resolvePool(databaseUrl: string, settings: PoolSettings): ResolvedPool {
  const url = new URL(databaseUrl);
  const params = url.searchParams;
  const limitFromUrl = !settings.fixedSize && params.has("connection_limit");
  const timeoutFromUrl = params.has("pool_timeout");
  if (!limitFromUrl) params.set("connection_limit", String(settings.connectionLimit));
  if (!timeoutFromUrl) params.set("pool_timeout", String(settings.poolTimeoutSeconds));
  return {
    url: url.toString(),
    connectionLimit: limitFromUrl ? positiveInteger(params.get("connection_limit")) : settings.connectionLimit,
    poolTimeoutSeconds: timeoutFromUrl ? positiveInteger(params.get("pool_timeout")) : settings.poolTimeoutSeconds,
    connectionLimitFromUrl: limitFromUrl,
    poolTimeoutFromUrl: timeoutFromUrl,
  };
}

/** A log line for the pool: sizes and their sources only (no URL). */
export function describePool(name: string, pool: ResolvedPool): string {
  const size = pool.connectionLimit === null ? "an unparsed number of" : String(pool.connectionLimit);
  const timeout = pool.poolTimeoutSeconds === null ? "an unparsed" : `${pool.poolTimeoutSeconds} s`;
  const source = (fromUrl: boolean) => (fromUrl ? "DATABASE_URL" : "configuration");
  return (
    `${name} pool: ${size} connections (from ${source(pool.connectionLimitFromUrl)}), ` +
    `${timeout} acquire timeout (from ${source(pool.poolTimeoutFromUrl)})`
  );
}
