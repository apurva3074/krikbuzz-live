/**
 * admin:promote — promote an existing FAN user to ADMIN.
 *
 *   npm run admin:promote -- --email <email> --confirm-database <database-name> --confirm-host <hostname>
 *
 * Operational CLI only: there is deliberately no HTTP endpoint for this.
 *
 * Safety:
 * - Prints the target database name and hostname (never credentials) and
 *   refuses to touch the database unless BOTH --confirm-database and
 *   --confirm-host exactly match the configured DATABASE_URL. The host is
 *   required because different environments (e.g. Neon projects, whose
 *   default database is always "neondb") can share a database name.
 * - Only the `role` column is written, and only from FAN to ADMIN
 *   (conditional update, so a concurrent change cannot be overwritten).
 * - The Prisma connection is closed on every path.
 *
 * Exit codes: 0 success / already ADMIN, 1 failure, 2 usage or confirmation error.
 *
 * Production: run the compiled script (`node dist/scripts/promote-admin.js`,
 * which is what `npm run admin:promote` does), so no dev dependency is needed.
 * Configuration comes from the same validated loader as the server
 * (src/config/env.ts): real environment variables, falling back to server/.env.
 */
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { Prisma, UserRole } from "../generated/prisma/client.js";
import { emailField } from "../modules/auth/auth.schemas.js";

export const EXIT_OK = 0;
export const EXIT_FAILURE = 1;
export const EXIT_USAGE = 2;

export const USAGE = [
  "Usage:",
  "  npm run admin:promote -- --email <email> --confirm-database <database-name> --confirm-host <hostname>",
  "",
  "Promotes an existing FAN user to ADMIN in the database named by DATABASE_URL.",
  "--confirm-database and --confirm-host must exactly match that database's name and",
  "hostname; run once without them to see which database is targeted.",
].join("\n");

const LOG_PREFIX = "[admin:promote]";

export class CliUsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CliUsageError";
  }
}

export interface PromoteArgs {
  help: boolean;
  email: string;
  confirmDatabase: string | undefined;
  confirmHost: string | undefined;
}

/** Parses and validates CLI arguments. Throws CliUsageError on any problem. */
export function parsePromoteArgs(argv: readonly string[]): PromoteArgs {
  let parsed: ReturnType<typeof parseCliArgs>;
  try {
    parsed = parseCliArgs(argv);
  } catch (error) {
    throw new CliUsageError(error instanceof Error ? error.message : "Invalid arguments");
  }

  // Reject repeated flags instead of silently taking the last value.
  const seen = new Set<string>();
  for (const token of parsed.tokens ?? []) {
    if (token.kind !== "option") continue;
    if (seen.has(token.name)) throw new CliUsageError(`Option --${token.name} was given more than once`);
    seen.add(token.name);
  }

  const { values } = parsed;
  if (values.help) return { help: true, email: "", confirmDatabase: undefined, confirmHost: undefined };

  if (values.email === undefined || values.email.trim() === "") {
    throw new CliUsageError("Missing required option --email <email>");
  }
  const email = emailField.safeParse(values.email);
  if (!email.success) {
    throw new CliUsageError("--email is not a valid email address");
  }

  return {
    help: false,
    email: email.data,
    confirmDatabase: values["confirm-database"],
    confirmHost: values["confirm-host"],
  };
}

function parseCliArgs(argv: readonly string[]) {
  return parseArgs({
    args: [...argv],
    options: {
      email: { type: "string" },
      "confirm-database": { type: "string" },
      "confirm-host": { type: "string" },
      help: { type: "boolean", short: "h" },
    },
    strict: true,
    allowPositionals: false,
    tokens: true,
  });
}

export interface DatabaseTarget {
  database: string;
  /** Hostname only, lower-cased; never credentials. */
  host: string;
  /** Explicit port, or undefined when the URL uses the default. */
  port: string | undefined;
}

/**
 * Database name, hostname and port from a connection string. Username and
 * password are never read into the result.
 */
export function describeDatabaseUrl(url: string): DatabaseTarget {
  const parsed = new URL(url);
  const database = decodeURIComponent(parsed.pathname.replace(/^\//, ""));
  if (!database) throw new Error("DATABASE_URL does not name a database");
  if (!parsed.hostname) throw new Error("DATABASE_URL does not name a host");
  // The WHATWG URL parser only lower-cases hosts of "special" schemes (http,
  // https, ...), not postgresql://. Hostnames are case-insensitive, so
  // normalise here: the displayed host is exactly what must be confirmed.
  return { database, host: parsed.hostname.toLowerCase(), port: parsed.port || undefined };
}

/**
 * The only user fields the CLI reads or returns: never the password hash or
 * any other account field. Messages name the user by the --email given
 * (already normalised like signup and login), which is what the lookup matched.
 */
const userSelect = { id: true, role: true } as const;
type PromotableUser = { id: string; role: UserRole };

/** The minimal database surface the CLI uses (satisfied by the shared PrismaClient). */
export interface PromoteDb {
  user: {
    findUnique(args: {
      where: { email: string };
      select: typeof userSelect;
    }): Promise<PromotableUser | null>;
    update(args: {
      where: { id: string; role: UserRole };
      data: { role: UserRole };
      select: typeof userSelect;
    }): Promise<PromotableUser>;
  };
  $disconnect(): Promise<void>;
}

export interface PromoteDeps {
  db: PromoteDb;
  databaseUrl: string;
  out: (line: string) => void;
  err: (line: string) => void;
}

/** Error class and Prisma code only: messages can contain hosts or query details. */
function describeError(error: unknown): string {
  if (error instanceof Prisma.PrismaClientKnownRequestError) return `${error.name} (${error.code})`;
  if (error instanceof Error) return error.name;
  return "unknown error";
}

/**
 * Runs the CLI and returns the process exit code. Never touches the database
 * before the target has been confirmed, and always disconnects.
 */
export async function runPromoteAdmin(
  argv: readonly string[],
  { db, databaseUrl, out, err }: PromoteDeps,
): Promise<number> {
  try {
    let args: PromoteArgs;
    try {
      args = parsePromoteArgs(argv);
    } catch (error) {
      if (!(error instanceof CliUsageError)) throw error;
      err(`${LOG_PREFIX} Error: ${error.message}`);
      err(USAGE);
      return EXIT_USAGE;
    }

    if (args.help) {
      out(USAGE);
      return EXIT_OK;
    }

    let target: DatabaseTarget;
    try {
      target = describeDatabaseUrl(databaseUrl);
    } catch {
      err(`${LOG_PREFIX} Error: DATABASE_URL could not be parsed. No changes made.`);
      return EXIT_FAILURE;
    }

    out(
      `${LOG_PREFIX} Target database: "${target.database}" on host ${target.host}` +
        (target.port ? ` (port ${target.port})` : ""),
    );

    // Both confirmations are required and checked before ANY database query.
    if (args.confirmDatabase === undefined || args.confirmHost === undefined) {
      err(
        `${LOG_PREFIX} Refusing to run: confirmation of both the database name and host is required. No changes made.`,
      );
      err(
        `${LOG_PREFIX} If this is the intended database, re-run with: ` +
          `--confirm-database ${target.database} --confirm-host ${target.host}`,
      );
      return EXIT_USAGE;
    }

    // Supplied values are never echoed: only which confirmation failed.
    const mismatched = [
      args.confirmDatabase !== target.database ? "--confirm-database" : null,
      args.confirmHost !== target.host ? "--confirm-host" : null,
    ].filter((flag): flag is string => flag !== null);
    if (mismatched.length > 0) {
      err(
        `${LOG_PREFIX} Refusing to run: ${mismatched.join(" and ")} does not match the target ` +
          `(database "${target.database}" on host ${target.host}). No changes made.`,
      );
      return EXIT_USAGE;
    }

    const user = await db.user.findUnique({ where: { email: args.email }, select: userSelect });

    if (user === null) {
      err(`${LOG_PREFIX} Error: no user found with email ${args.email}. No changes made.`);
      return EXIT_FAILURE;
    }
    if (user.role === UserRole.ADMIN) {
      out(`${LOG_PREFIX} ${args.email} (id ${user.id}) is already ADMIN. No changes made.`);
      return EXIT_OK;
    }
    if (user.role !== UserRole.FAN) {
      err(`${LOG_PREFIX} Error: ${args.email} has role ${user.role}; only FAN users can be promoted. No changes made.`);
      return EXIT_FAILURE;
    }

    // Conditional on the role still being FAN; writes the role column only.
    const updated = await db.user.update({
      where: { id: user.id, role: UserRole.FAN },
      data: { role: UserRole.ADMIN },
      select: userSelect,
    });

    out(`${LOG_PREFIX} Promoted ${args.email} (id ${updated.id}): FAN -> ${updated.role}.`);
    return EXIT_OK;
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025") {
      err(
        `${LOG_PREFIX} Error: the user's role changed while promoting; this run made no changes. Re-run to check the current role.`,
      );
      return EXIT_FAILURE;
    }
    err(`${LOG_PREFIX} Error: database operation failed: ${describeError(error)}. No changes were confirmed.`);
    return EXIT_FAILURE;
  } finally {
    try {
      await db.$disconnect();
    } catch {
      err(`${LOG_PREFIX} Warning: the database connection did not close cleanly.`);
    }
  }
}

/** Entry point: loads the validated config and shared Prisma client lazily, so
 *  importing this module (e.g. in tests) has no side effects. */
async function main(): Promise<number> {
  const out = (line: string) => console.log(line);
  const err = (line: string) => console.error(line);

  let env: typeof import("../config/env.js").env;
  let prisma: typeof import("../lib/prisma.js").prisma;
  try {
    ({ env } = await import("../config/env.js"));
    ({ prisma } = await import("../lib/prisma.js"));
  } catch (error) {
    // EnvValidationError messages list key names only, never values.
    err(`${LOG_PREFIX} ${error instanceof Error ? error.message : "Configuration could not be loaded"}`);
    return EXIT_FAILURE;
  }

  return runPromoteAdmin(process.argv.slice(2), {
    db: prisma,
    databaseUrl: env.DATABASE_URL,
    out,
    err,
  });
}

const invokedDirectly =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (invokedDirectly) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    () => {
      console.error(`${LOG_PREFIX} Error: unexpected failure. No changes were confirmed.`);
      process.exitCode = EXIT_FAILURE;
    },
  );
}
