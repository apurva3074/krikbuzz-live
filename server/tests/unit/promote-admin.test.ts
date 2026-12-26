import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "../../src/config/env.js";
import { Prisma } from "../../src/generated/prisma/client.js";
import {
  CliUsageError,
  describeDatabaseUrl,
  EXIT_FAILURE,
  EXIT_OK,
  EXIT_USAGE,
  parsePromoteArgs,
  type PromoteDb,
  runPromoteAdmin,
} from "../../src/scripts/promote-admin.js";

// A fake target with credentials that must never be printed.
const DB_PASSWORD = "Sup3rS3cretDbPassw0rd";
const DATABASE_URL = `postgresql://ops_user:${DB_PASSWORD}@db.example.internal:5432/krikbuzz_prod?sslmode=require`;
const DB_NAME = "krikbuzz_prod";
const DB_HOST = "db.example.internal";

const userId = randomUUID();
const EMAIL = "apurva@example.com";
/** Exactly what the CLI selects: { id, role }. */
const fan = { id: userId, role: "FAN" as const };
const admin = { ...fan, role: "ADMIN" as const };

function knownError(code: string) {
  return new Prisma.PrismaClientKnownRequestError(`internal message mentioning db.example.internal and ${DB_PASSWORD}`, {
    code,
    clientVersion: "6.19.3",
  });
}

function setup() {
  const db = {
    user: { findUnique: vi.fn(), update: vi.fn() },
    $disconnect: vi.fn().mockResolvedValue(undefined),
  };
  const lines: string[] = [];
  const out = vi.fn((line: string) => lines.push(`OUT ${line}`));
  const err = vi.fn((line: string) => lines.push(`ERR ${line}`));
  const run = (argv: string[]) =>
    runPromoteAdmin(argv, { db: db as unknown as PromoteDb, databaseUrl: DATABASE_URL, out, err });
  return { db, out, err, lines, run, text: () => lines.join("\n") };
}

let t: ReturnType<typeof setup>;
beforeEach(() => {
  t = setup();
});

const confirmed = (email = EMAIL) => [
  "--email",
  email,
  "--confirm-database",
  DB_NAME,
  "--confirm-host",
  DB_HOST,
];

/** Every scenario must close the connection and never print secrets. */
function expectSafeCompletion() {
  expect(t.db.$disconnect).toHaveBeenCalledTimes(1);
  const output = t.text();
  expect(output).not.toContain(DB_PASSWORD);
  expect(output).not.toContain("ops_user");
  expect(output).not.toContain(env.JWT_SECRET);
  expect(output).not.toContain("postgresql://");
}

describe("parsePromoteArgs", () => {
  it("normalises the email like signup/login (trim + lower-case)", () => {
    expect(
      parsePromoteArgs(["--email", "  Apurva@Example.COM ", "--confirm-database", "x", "--confirm-host", "h"]),
    ).toEqual({
      help: false,
      email: "apurva@example.com",
      confirmDatabase: "x",
      confirmHost: "h",
    });
  });

  it("accepts --flag=value syntax", () => {
    const args = parsePromoteArgs(["--email=a@b.co", "--confirm-database=db", "--confirm-host=h.example"]);
    expect(args).toMatchObject({ email: "a@b.co", confirmDatabase: "db", confirmHost: "h.example" });
  });

  it("leaves absent confirmations undefined (checked later, before any query)", () => {
    expect(parsePromoteArgs(["--email", "a@b.co"])).toMatchObject({
      confirmDatabase: undefined,
      confirmHost: undefined,
    });
  });

  it.each([
    ["no arguments", [], /Missing required option --email/],
    ["empty email", ["--email", "   "], /Missing required option --email/],
    ["--email without value", ["--email"], /argument missing|requires a value|--email/i],
    ["invalid email", ["--email", "not-an-email"], /not a valid email/],
    ["unknown option", ["--email", "a@b.co", "--role", "ADMIN"], /Unknown option/i],
    ["positional argument", ["a@b.co"], /positional|Unexpected argument/i],
    ["repeated flag", ["--email", "a@b.co", "--email", "c@d.co"], /more than once/],
    ["repeated --confirm-host", ["--email", "a@b.co", "--confirm-host", "a", "--confirm-host", "b"], /more than once/],
  ])("rejects %s", (_label, argv, message) => {
    expect(() => parsePromoteArgs(argv)).toThrow(CliUsageError);
    expect(() => parsePromoteArgs(argv)).toThrow(message);
  });
});

describe("describeDatabaseUrl", () => {
  it("returns database name, hostname and port without credentials", () => {
    const target = describeDatabaseUrl(DATABASE_URL);
    expect(target).toEqual({ database: DB_NAME, host: DB_HOST, port: "5432" });
    expect(JSON.stringify(target)).not.toContain(DB_PASSWORD);
    expect(JSON.stringify(target)).not.toContain("ops_user");
  });

  it("reports no port when the URL uses the default, and lower-cases the hostname", () => {
    expect(describeDatabaseUrl("postgresql://u:p@EP-Demo.Example.COM/app_db")).toEqual({
      database: "app_db",
      host: "ep-demo.example.com",
      port: undefined,
    });
  });

  it("throws when no database or no host is named", () => {
    expect(() => describeDatabaseUrl("postgresql://u:p@h/")).toThrow();
    expect(() => describeDatabaseUrl("postgresql:///app_db")).toThrow();
  });
});

describe("runPromoteAdmin — usage errors (exit 2, no database access)", () => {
  it.each([
    ["missing email", ["--confirm-database", DB_NAME]],
    ["invalid email", ["--email", "nope", "--confirm-database", DB_NAME]],
  ])("%s", async (_label, argv) => {
    expect(await t.run(argv)).toBe(EXIT_USAGE);
    expect(t.db.user.findUnique).not.toHaveBeenCalled();
    expect(t.text()).toContain("Usage:");
    expectSafeCompletion();
  });

  it("--help prints usage and exits 0 without database access", async () => {
    expect(await t.run(["--help"])).toBe(EXIT_OK);
    expect(t.out).toHaveBeenCalledWith(expect.stringContaining("Usage:"));
    expect(t.db.user.findUnique).not.toHaveBeenCalled();
    expectSafeCompletion();
  });
});

describe("runPromoteAdmin — database confirmation", () => {
  function expectNoDatabaseAccess() {
    expect(t.db.user.findUnique).not.toHaveBeenCalled();
    expect(t.db.user.update).not.toHaveBeenCalled();
  }

  it("missing both confirmations: shows the target (no credentials), refuses, exit 2", async () => {
    expect(await t.run(["--email", EMAIL])).toBe(EXIT_USAGE);

    expect(t.text()).toContain(`Target database: "${DB_NAME}" on host ${DB_HOST} (port 5432)`);
    expect(t.text()).toContain("confirmation of both the database name and host is required");
    expect(t.text()).toContain(`--confirm-database ${DB_NAME} --confirm-host ${DB_HOST}`);
    expectNoDatabaseAccess();
    expectSafeCompletion();
  });

  it.each([
    ["host missing (database confirmed)", ["--email", EMAIL, "--confirm-database", DB_NAME]],
    ["database missing (host confirmed)", ["--email", EMAIL, "--confirm-host", DB_HOST]],
  ])("%s: refuses, exit 2, no database access", async (_label, argv) => {
    expect(await t.run(argv)).toBe(EXIT_USAGE);

    expect(t.text()).toContain("confirmation of both the database name and host is required");
    expectNoDatabaseAccess();
    expectSafeCompletion();
  });

  it.each([
    ["different database", "neondb"],
    ["different case", "KRIKBUZZ_PROD"],
    ["surrounding whitespace", ` ${DB_NAME} `],
    ["prefix only", "krikbuzz"],
    ["empty", ""],
  ])("incorrect database confirmation (%s): refuses, exit 2", async (_label, value) => {
    const argv = ["--email", EMAIL, "--confirm-database", value, "--confirm-host", DB_HOST];
    expect(await t.run(argv)).toBe(EXIT_USAGE);

    expect(t.text()).toContain("--confirm-database does not match the target");
    expect(t.text()).not.toContain("--confirm-host does not match");
    expectNoDatabaseAccess();
    expectSafeCompletion();
  });

  it.each([
    ["a different host with the same database name", "other-project.example.internal"],
    ["different case", "DB.EXAMPLE.INTERNAL"],
    ["host:port", `${DB_HOST}:5432`],
    ["Neon pooler/direct variant", "db-pooler.example.internal"],
    ["surrounding whitespace", ` ${DB_HOST} `],
    ["a full connection string", DATABASE_URL],
    ["empty", ""],
  ])("incorrect host confirmation (%s): refuses, exit 2", async (_label, value) => {
    const argv = ["--email", EMAIL, "--confirm-database", DB_NAME, "--confirm-host", value];
    expect(await t.run(argv)).toBe(EXIT_USAGE);

    expect(t.text()).toContain("--confirm-host does not match the target");
    expectNoDatabaseAccess();
    expectSafeCompletion();
  });

  it("both incorrect: names both flags, exit 2", async () => {
    const argv = ["--email", EMAIL, "--confirm-database", "neondb", "--confirm-host", "elsewhere.example"];
    expect(await t.run(argv)).toBe(EXIT_USAGE);

    expect(t.text()).toContain("--confirm-database and --confirm-host does not match");
    expectNoDatabaseAccess();
  });

  it("does not echo the supplied (wrong) confirmation values", async () => {
    await t.run([
      "--email",
      EMAIL,
      "--confirm-database",
      "pasted-secret-db-value",
      "--confirm-host",
      "pasted-secret-host-value",
    ]);
    expect(t.text()).not.toContain("pasted-secret-db-value");
    expect(t.text()).not.toContain("pasted-secret-host-value");
  });

  it("an unparseable DATABASE_URL fails safely (exit 1, no access)", async () => {
    const code = await runPromoteAdmin(confirmed(), {
      db: t.db as unknown as PromoteDb,
      databaseUrl: "not a url",
      out: t.out,
      err: t.err,
    });
    expect(code).toBe(EXIT_FAILURE);
    expect(t.db.user.findUnique).not.toHaveBeenCalled();
    expect(t.db.$disconnect).toHaveBeenCalledTimes(1);
  });
});

describe("runPromoteAdmin — promotion", () => {
  it("promotes an existing FAN: role-only conditional update, exit 0", async () => {
    t.db.user.findUnique.mockResolvedValue(fan);
    t.db.user.update.mockResolvedValue(admin);

    expect(await t.run(confirmed("  APURVA@example.com "))).toBe(EXIT_OK);

    // Only { id, role } is ever selected: never the password hash or any other field.
    expect(t.db.user.findUnique).toHaveBeenCalledWith({
      where: { email: "apurva@example.com" },
      select: { id: true, role: true },
    });
    expect(t.db.user.update).toHaveBeenCalledTimes(1);
    expect(t.db.user.update).toHaveBeenCalledWith({
      where: { id: userId, role: "FAN" },
      data: { role: "ADMIN" }, // nothing but the role is written
      select: { id: true, role: true },
    });
    expect(t.text()).toContain(`Promoted apurva@example.com (id ${userId}): FAN -> ADMIN.`);
    expect(t.text()).not.toMatch(/passwordHash|\$2[aby]\$/);
    expectSafeCompletion();
  });

  it("an existing ADMIN is reported without any update, exit 0", async () => {
    t.db.user.findUnique.mockResolvedValue(admin);

    expect(await t.run(confirmed())).toBe(EXIT_OK);

    expect(t.db.user.update).not.toHaveBeenCalled();
    expect(t.text()).toContain("is already ADMIN. No changes made.");
    expectSafeCompletion();
  });

  it("a nonexistent user is a clear error, exit 1, no update", async () => {
    t.db.user.findUnique.mockResolvedValue(null);

    expect(await t.run(confirmed("ghost@example.com"))).toBe(EXIT_FAILURE);

    expect(t.db.user.update).not.toHaveBeenCalled();
    expect(t.err).toHaveBeenCalledWith(expect.stringContaining("no user found with email ghost@example.com"));
    expectSafeCompletion();
  });
});

describe("runPromoteAdmin — database errors", () => {
  it("lookup failure: exit 1, no update, no internal details", async () => {
    t.db.user.findUnique.mockRejectedValue(knownError("P1001"));

    expect(await t.run(confirmed())).toBe(EXIT_FAILURE);

    expect(t.db.user.update).not.toHaveBeenCalled();
    expect(t.text()).toContain("database operation failed: PrismaClientKnownRequestError (P1001)");
    expect(t.text()).not.toContain("db.example.internal and"); // Prisma message not printed
    expectSafeCompletion();
  });

  it("update failure: exit 1", async () => {
    t.db.user.findUnique.mockResolvedValue(fan);
    t.db.user.update.mockRejectedValue(new Error(`connect ECONNREFUSED ${DB_PASSWORD}`));

    expect(await t.run(confirmed())).toBe(EXIT_FAILURE);
    expect(t.text()).toContain("database operation failed: Error");
    expectSafeCompletion();
  });

  it("role changed concurrently (P2025 on the conditional update): exit 1, explained", async () => {
    t.db.user.findUnique.mockResolvedValue(fan);
    t.db.user.update.mockRejectedValue(knownError("P2025"));

    expect(await t.run(confirmed())).toBe(EXIT_FAILURE);
    expect(t.text()).toContain("role changed while promoting");
    expectSafeCompletion();
  });

  it("a failing disconnect is reported as a warning without masking the result", async () => {
    t.db.user.findUnique.mockResolvedValue(admin);
    t.db.$disconnect.mockRejectedValue(new Error("socket hang up"));

    expect(await t.run(confirmed())).toBe(EXIT_OK);
    expect(t.err).toHaveBeenCalledWith(expect.stringContaining("did not close cleanly"));
  });
});
