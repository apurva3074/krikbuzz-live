import { z } from "zod";

/**
 * Environment variable schema. Pure: no I/O, no process.env access, so it can
 * be unit-tested with arbitrary inputs. `src/config/env.ts` applies it to the
 * real process environment at startup.
 *
 * Error messages are written here explicitly and never include the received
 * value, so secrets (JWT_SECRET, DATABASE_URL credentials) cannot leak into
 * logs when validation fails.
 */

/** dotenv yields "" for `KEY=`; treat that as "not set" so defaults apply. */
const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => (value === "" ? undefined : value), schema);

export const envSchema = z.object({
  NODE_ENV: optional(
    z
      .enum(["development", "test", "production"], {
        error: 'must be one of "development", "test", "production"',
      })
      .default("development"),
  ),

  PORT: optional(
    z.coerce
      .number({ error: "must be a number" })
      .int({ error: "must be an integer" })
      .min(1, { error: "must be between 1 and 65535" })
      .max(65535, { error: "must be between 1 and 65535" })
      .default(4000),
  ),

  DATABASE_URL: z
    .string({ error: "is required" })
    .min(1, { error: "is required" })
    .refine(
      (value) => {
        try {
          const { protocol } = new URL(value);
          return protocol === "postgresql:" || protocol === "postgres:";
        } catch {
          return false;
        }
      },
      { error: "must be a valid postgresql:// connection string" },
    ),

  // Direct (non-pooled) PostgreSQL URL for the simulator's advisory-lock
  // leadership connection. Optional and deliberately not validated here: the
  // leadership module checks it and, if it is missing or pooled, logs an
  // error and skips leadership while the HTTP server keeps running.
  DIRECT_DATABASE_URL: optional(z.string().optional()),

  JWT_SECRET: z
    .string({ error: "is required" })
    .min(32, { error: "must be at least 32 characters" }),

  JWT_EXPIRES_IN: optional(
    z
      .string()
      .regex(/^[1-9]\d*[smhd]$/, {
        error: 'must be a duration such as "15m", "1h" or "7d"',
      })
      .default("1h"),
  ),

  BCRYPT_ROUNDS: optional(
    z.coerce
      .number({ error: "must be a number" })
      .int({ error: "must be an integer" })
      .min(10, { error: "must be between 10 and 15" })
      .max(15, { error: "must be between 10 and 15" })
      .default(12),
  ),
});

export type Env = z.infer<typeof envSchema>;

export class EnvValidationError extends Error {
  readonly issues: readonly string[];

  constructor(issues: readonly string[]) {
    super(
      `Invalid environment configuration:\n${issues.map((i) => `  - ${i}`).join("\n")}\n` +
        "Check server/.env against server/.env.example.",
    );
    this.name = "EnvValidationError";
    this.issues = issues;
  }
}

/**
 * Validates `source` and returns a typed, frozen config object.
 * Throws EnvValidationError listing each invalid key (never its value).
 */
export function parseEnv(source: Record<string, string | undefined>): Readonly<Env> {
  const result = envSchema.safeParse(source);

  if (!result.success) {
    const issues = result.error.issues.map(
      (issue) => `${issue.path.join(".") || "(root)"} ${issue.message}`,
    );
    throw new EnvValidationError(issues);
  }

  return Object.freeze(result.data);
}
