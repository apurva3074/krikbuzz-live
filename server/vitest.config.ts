import { existsSync, readFileSync } from "node:fs";
import { parse } from "dotenv";
import { defineConfig } from "vitest/config";

const testEnvPath = new URL("./.env.test", import.meta.url);
const testEnv = existsSync(testEnvPath) ? parse(readFileSync(testEnvPath)) : {};

// Unit tests must never reach a database. They get an unroutable placeholder
// so that any accidental database access fails fast instead of hitting dev.
// Their configuration is fixed here (never read from .env or .env.test), and
// the JWT secret is a public, test-only value.
const UNIT_ENV = {
  NODE_ENV: "test",
  DATABASE_URL: "postgresql://unit:unit@127.0.0.1:1/no_database_in_unit_tests",
  JWT_SECRET: "unit-tests-only-not-a-real-secret-0123456789",
  JWT_EXPIRES_IN: "24h",
  BCRYPT_ROUNDS: "10",
};

export default defineConfig({
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          include: ["tests/unit/**/*.test.ts"],
          env: UNIT_ENV,
        },
      },
      {
        extends: true,
        test: {
          name: "integration",
          include: ["tests/integration/**/*.test.ts"],
          // Never inherit DATABASE_URL or the test host allowlist from the
          // shell: only .env.test counts (an unset value fails the guard closed).
          env: {
            ...testEnv,
            NODE_ENV: "test",
            DATABASE_URL: testEnv.DATABASE_URL ?? "",
            TEST_DATABASE_EXPECTED_HOST: testEnv.TEST_DATABASE_EXPECTED_HOST ?? "",
            TEST_DATABASE_PROTECTED_HOSTS: testEnv.TEST_DATABASE_PROTECTED_HOSTS ?? "",
          },
          // Mandatory database safety guard (see tests/support/test-db-guard.ts).
          globalSetup: ["tests/support/integration-global-setup.ts"],
          setupFiles: ["tests/support/integration-setup.ts"],
          // Integration tests share one database: run files sequentially.
          fileParallelism: false,
        },
      },
    ],
  },
});
