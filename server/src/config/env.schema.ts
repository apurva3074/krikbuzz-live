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

/** scheme://host[:port] with nothing else (what a browser sends as Origin). */
function isExactOrigin(value: string): boolean {
  try {
    const url = new URL(value);
    return (url.protocol === "http:" || url.protocol === "https:") && url.origin === value;
  } catch {
    return false;
  }
}

/** dotenv yields "" for `KEY=`; treat that as "not set" so defaults apply. */
const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => (value === "" ? undefined : value), schema);

/** An optional integer setting within [min, max]. */
const integerSetting = (min: number, max: number, fallback: number) => {
  const range = { error: `must be between ${min} and ${max}` };
  return optional(
    z.coerce
      .number({ error: "must be a number" })
      .int({ error: "must be an integer" })
      .min(min, range)
      .max(max, range)
      .default(fallback),
  );
};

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

  // Prisma connection pool of this process (see docs/realtime.md, "Database
  // pools"). Applied to DATABASE_URL as connection_limit / pool_timeout; a
  // value already present in DATABASE_URL takes precedence.
  DATABASE_POOL_SIZE: integerSetting(1, 100, 10),
  DATABASE_POOL_TIMEOUT_SECONDS: integerSetting(1, 120, 10),
  // Dedicated pool for the simulator's persistence and recovery, so realtime
  // reads can never starve its writes. Always exactly this size (a
  // connection_limit in DATABASE_URL does not apply to it). Opened lazily:
  // instances that never become leader open no connection.
  SIMULATOR_DATABASE_POOL_SIZE: integerSetting(1, 20, 3),

  // Direct (non-pooled) PostgreSQL URL for the simulator's advisory-lock
  // leadership connection. Optional and deliberately not validated here: the
  // leadership module checks it and, if it is missing or pooled, logs an
  // error and skips leadership while the HTTP server keeps running.
  DIRECT_DATABASE_URL: optional(z.string().optional()),

  // Comma-separated browser origins allowed to open the WebSocket (e.g.
  // "https://app.example.com,https://www.example.com"). Required in
  // production. A request without an Origin header (a non-browser client)
  // is always allowed; one with an Origin must match this list, or, outside
  // production only, be a localhost origin. Each entry must be an exact
  // origin: scheme://host[:port], no path. See docs/realtime.md.
  WS_ALLOWED_ORIGINS: optional(
    z
      .string()
      .transform((value) =>
        value
          .split(",")
          .map((origin) => origin.trim())
          .filter((origin) => origin.length > 0),
      )
      .refine((origins) => origins.length > 0, { error: "must list at least one origin" })
      .refine((origins) => origins.every(isExactOrigin), {
        error: "must be comma-separated origins such as https://app.example.com",
      })
      .optional(),
  ),

  // WebSocket connection limits, enforced per server instance (see
  // docs/realtime.md). Defaults match DEFAULT_GATEWAY_LIMITS. "Per IP" means
  // per IPv4 address or per IPv6 /64. Connections are anonymous unless the
  // client sends an optional token, so "unauthenticated" counts anonymous
  // connections. The defaults admit well over 50 clients behind one address.
  WS_MAX_CONNECTIONS: integerSetting(1, 100_000, 1_000),
  WS_MAX_UNAUTHENTICATED: integerSetting(1, 100_000, 1_000),
  WS_MAX_CONNECTIONS_PER_USER: integerSetting(1, 1_000, 5),
  WS_MAX_CONNECTIONS_PER_IP: integerSetting(1, 100_000, 500),
  WS_MAX_UNAUTHENTICATED_PER_IP: integerSetting(1, 100_000, 500),
  WS_MAX_UPGRADES_PER_IP_PER_MINUTE: integerSetting(1, 10_000, 100),
  // Proxies in front of the server that append to X-Forwarded-For. 0 (the
  // default) ignores the header. Set it only when the server is reachable
  // exclusively through those proxies. Also used for the client address of
  // the failed-login limits.
  WS_TRUSTED_PROXY_HOPS: integerSetting(0, 10, 0),
  // Replay and read-admission limits, per instance (defaults match
  // DEFAULT_FEED_LIMITS). A reconnect always replays every ball after its
  // cursor. A LIVE subscriber that falls more than WS_MAX_RECOVERY_BACKLOG
  // balls behind the feed is closed as a slow consumer (1013) instead of
  // being caught up by reads outside the admission budget; it then
  // reconnects into an admitted replay. Subscribers' database reads
  // (snapshots and replay pages) run at most WS_MAX_CONCURRENT_DB_READS at
  // once, with at most WS_MAX_DB_READ_WAITERS waiting (more are closed with
  // 1013). Values above WS_MAX_CONNECTIONS are allowed and simply unreachable.
  WS_MAX_RECOVERY_BACKLOG: integerSetting(1, 100_000, 1_000),
  WS_MAX_CONCURRENT_DB_READS: integerSetting(1, 1_000, 8),
  WS_MAX_DB_READ_WAITERS: integerSetting(0, 10_000, 64),

  // GET /api/matches/:id/balls streams whole histories page by page; at most
  // this many run at once per instance (more get 503 with Retry-After).
  HTTP_MAX_CONCURRENT_BALL_HISTORY_READS: integerSetting(1, 100, 4),

  JWT_SECRET: z
    .string({ error: "is required" })
    .min(32, { error: "must be at least 32 characters" }),

  // Access-token lifetime. The product decision is 24 hours (no refresh
  // tokens); other values remain possible for tests and operations.
  JWT_EXPIRES_IN: optional(
    z
      .string()
      .regex(/^[1-9]\d*[smhd]$/, {
        error: 'must be a duration such as "15m", "1h" or "7d"',
      })
      .default("24h"),
  ),

  // Failed-login limits, per instance (see modules/auth/auth.rate-limit.ts
  // and docs/authentication.md). Failures are counted per email + client
  // address, per client address and per email within a fixed window; a
  // counter at its limit answers 429 until its window ends. The client
  // address honours WS_TRUSTED_PROXY_HOPS. Signup is not limited this way.
  LOGIN_MAX_FAILURES_PER_EMAIL_AND_IP: integerSetting(1, 1_000, 5),
  LOGIN_MAX_FAILURES_PER_IP: integerSetting(1, 100_000, 100),
  LOGIN_MAX_FAILURES_PER_EMAIL: integerSetting(1, 100_000, 50),
  LOGIN_FAILURE_WINDOW_SECONDS: integerSetting(10, 86_400, 900),

  BCRYPT_ROUNDS: optional(
    z.coerce
      .number({ error: "must be a number" })
      .int({ error: "must be an integer" })
      .min(10, { error: "must be between 10 and 15" })
      .max(15, { error: "must be between 10 and 15" })
      .default(12),
  ),

  // AI features (src/modules/ai, docs/ai.md): ball commentary, chat
  // moderation and Ask the Match. The provider is Anthropic (Claude), Groq
  // or Google Gemini.
  // AI_PROVIDER: "anthropic" (needs ANTHROPIC_API_KEY), "groq" (needs
  // GROQ_API_KEY), "gemini" (needs GEMINI_API_KEY), "fake" (canned offline
  // answers, for local development) or "off". When unset it is the first of
  // anthropic, groq, gemini whose key is set, otherwise "off". With "off",
  // no commentary is written, chat is not moderated and /ask answers 503.
  AI_PROVIDER: optional(
    z
      .enum(["anthropic", "groq", "gemini", "fake", "off"], { error: 'must be one of "anthropic", "groq", "gemini", "fake", "off"' })
      .optional(),
  ),
  // Never logged or echoed in errors.
  ANTHROPIC_API_KEY: optional(z.string().min(1).optional()),
  // Claude model id for every AI feature (anthropic provider).
  AI_MODEL: optional(z.string().regex(/^[a-z0-9][a-z0-9.-]{1,99}$/, { error: "must be a model id such as claude-opus-5-6" }).default("claude-opus-5-6")),
  // Never logged or echoed in errors.
  GROQ_API_KEY: optional(z.string().min(1).optional()),
  // Groq model id for every AI feature (groq provider). It must support
  // strict structured outputs (json_schema), e.g. openai/gpt-oss-20b.
  GROQ_MODEL: optional(
    z
      .string()
      .regex(/^[A-Za-z0-9][A-Za-z0-9._/-]{1,99}$/, { error: "must be a model id such as openai/gpt-oss-20b" })
      .default("openai/gpt-oss-20b"),
  ),
  // Never logged or echoed in errors.
  GEMINI_API_KEY: optional(z.string().min(1).optional()),
  // Gemini model id for every AI feature (gemini provider), e.g.
  // gemini-3.5-flash-lite or gemini-3.8-flash.
  GEMINI_MODEL: optional(
    z
      .string()
      .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{1,99}$/, { error: "must be a model id such as gemini-3.5-flash-lite" })
      .default("gemini-3.5-flash-lite"),
  ),
  // Per-attempt request timeout and SDK retries (on connection errors,
  // 408/409/429 and 5xx). A single AI call can take up to
  // AI_TIMEOUT_MS * (AI_MAX_RETRIES + 1); chat moderation has its own
  // shorter overall deadline (AI_MODERATION_DEADLINE_MS).
  AI_TIMEOUT_MS: integerSetting(1_000, 120_000, 20_000),
  AI_MAX_RETRIES: integerSetting(0, 5, 2),
  AI_MODERATION_DEADLINE_MS: integerSetting(1_000, 60_000, 10_000),
  // Which balls get AI commentary: "key" (boundaries, wickets and the last
  // ball of each over: about 2-3 AI calls per over, within free-tier rate
  // limits) or "all" (one AI call per ball).
  COMMENTARY_BALLS: optional(z.enum(["key", "all"], { error: 'must be one of "key", "all"' }).default("key")),
}).superRefine((env, ctx) => {
  // Relations are only meaningful once every value is valid on its own.
  if (ctx.issues.length > 0) return;
  // A limit that can never be reached is a configuration mistake.
  const atMost = (key: keyof typeof env, limit: keyof typeof env) => {
    if ((env[key] as number) > (env[limit] as number)) {
      ctx.addIssue({ code: "custom", path: [key], message: `must not exceed ${limit}` });
    }
  };
  atMost("WS_MAX_UNAUTHENTICATED", "WS_MAX_CONNECTIONS");
  atMost("WS_MAX_CONNECTIONS_PER_USER", "WS_MAX_CONNECTIONS");
  atMost("WS_MAX_CONNECTIONS_PER_IP", "WS_MAX_CONNECTIONS");
  atMost("WS_MAX_UNAUTHENTICATED_PER_IP", "WS_MAX_CONNECTIONS_PER_IP");
  atMost("WS_MAX_UNAUTHENTICATED_PER_IP", "WS_MAX_UNAUTHENTICATED");
  if (env.AI_PROVIDER === "anthropic" && env.ANTHROPIC_API_KEY === undefined) {
    ctx.addIssue({ code: "custom", path: ["ANTHROPIC_API_KEY"], message: 'is required when AI_PROVIDER is "anthropic"' });
  }
  if (env.AI_PROVIDER === "groq" && env.GROQ_API_KEY === undefined) {
    ctx.addIssue({ code: "custom", path: ["GROQ_API_KEY"], message: 'is required when AI_PROVIDER is "groq"' });
  }
  if (env.AI_PROVIDER === "gemini" && env.GEMINI_API_KEY === undefined) {
    ctx.addIssue({ code: "custom", path: ["GEMINI_API_KEY"], message: 'is required when AI_PROVIDER is "gemini"' });
  }
  // Production never accepts arbitrary browser origins.
  if (env.NODE_ENV === "production" && env.WS_ALLOWED_ORIGINS === undefined) {
    ctx.addIssue({ code: "custom", path: ["WS_ALLOWED_ORIGINS"], message: "is required in production" });
  }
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
