import { resolveDirectDatabaseUrl } from "../../src/modules/simulator/simulator.leadership.js";
import { assertSafeTestDatabase, readEnvFile, readTestHostPolicy } from "./test-db-guard.js";

/**
 * The direct (non-pooled) URL of the dedicated TEST database, for tests that
 * need a dedicated pg connection (advisory-lock leadership).
 *
 * Uses DIRECT_DATABASE_URL from .env.test when set; otherwise derives it from
 * the guarded test DATABASE_URL by removing Neon's "-pooler" host suffix
 * (test-only; production never derives it). The test-database guard is
 * applied either way, before anything connects.
 */
export function directTestUrl(): string {
  const devEnv = readEnvFile(new URL("../../.env", import.meta.url));
  const configured = process.env.DIRECT_DATABASE_URL;
  let url = configured !== undefined && configured !== "" ? configured : undefined;
  if (url === undefined) {
    const pooled = new URL(process.env.DATABASE_URL!);
    pooled.hostname = pooled.hostname.replace("-pooler", "");
    url = pooled.toString();
  }
  assertSafeTestDatabase(url, [devEnv.DATABASE_URL, devEnv.DIRECT_DATABASE_URL], readTestHostPolicy(process.env));
  const resolved = resolveDirectDatabaseUrl(url);
  if (!resolved.ok) throw new Error(`Test direct URL unusable: ${resolved.reason}`);
  return resolved.url;
}
