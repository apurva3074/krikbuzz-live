import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../../src/app.js";
import { env } from "../../src/config/env.js";
import {
  describeDatabaseUrl,
  EXIT_FAILURE,
  EXIT_OK,
  EXIT_USAGE,
  type PromoteDb,
  runPromoteAdmin,
} from "../../src/scripts/promote-admin.js";
import { prisma, resetDatabase } from "../support/db.js";

/**
 * admin:promote CLI against the TEST database only (guarded by the
 * integration project's globalSetup/setupFiles and resetDatabase()).
 */
const app = createApp();
const SERVER_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const TEST_DATABASE_URL = process.env.DATABASE_URL!;
const { database: TEST_DB_NAME, host: TEST_DB_HOST } = describeDatabaseUrl(TEST_DATABASE_URL);
const TEST_DB_PASSWORD = decodeURIComponent(new URL(TEST_DATABASE_URL).password);

const account = { name: "Apurva", email: "apurva@example.com", password: "StrongPassword123" };

let token: string;
let userId: string;

/** Full row including the hash (explicit opt-in past the global omit). */
function fullRow(id: string) {
  return prisma.user.findUniqueOrThrow({ where: { id }, omit: { passwordHash: false } });
}

/** In-process run with the real shared Prisma client and a disconnect spy. */
async function runInProcess(argv: string[]) {
  const lines: string[] = [];
  const disconnect = vi.fn(() => prisma.$disconnect());
  const db: PromoteDb = { user: prisma.user, $disconnect: disconnect };
  const code = await runPromoteAdmin(argv, {
    db,
    databaseUrl: TEST_DATABASE_URL,
    out: (l) => lines.push(l),
    err: (l) => lines.push(l),
  });
  return { code, output: lines.join("\n"), disconnect };
}

/**
 * Runs the real CLI entry point as a subprocess with the TEST environment
 * only (NODE_ENV=test, so server/.env is never loaded). Output is inspected,
 * never printed.
 */
function runSubprocess(argv: string[], envOverrides: Record<string, string> = {}) {
  const result = spawnSync(
    process.execPath,
    ["--import", "tsx", "src/scripts/promote-admin.ts", ...argv],
    {
      cwd: SERVER_ROOT,
      env: { ...process.env, NODE_ENV: "test", ...envOverrides },
      encoding: "utf8",
      timeout: 60_000,
    },
  );
  return { code: result.status, output: `${result.stdout}\n${result.stderr}` };
}

function expectNoSecrets(output: string) {
  expect(output).not.toContain(env.JWT_SECRET);
  if (TEST_DB_PASSWORD) expect(output).not.toContain(TEST_DB_PASSWORD);
  expect(output).not.toMatch(/postgres(ql)?:\/\//);
}

const confirmed = (email = account.email) => [
  "--email",
  email,
  "--confirm-database",
  TEST_DB_NAME,
  "--confirm-host",
  TEST_DB_HOST,
];

beforeEach(async () => {
  await resetDatabase();
  const res = await request(app).post("/api/auth/signup").send(account).expect(201);
  token = res.body.token;
  userId = res.body.user.id;
});

afterAll(async () => {
  await resetDatabase();
  await prisma.$disconnect();
});

it("targets the test database", () => {
  expect(TEST_DB_NAME).toMatch(/_test$/);
});

describe("in-process (shared Prisma client)", () => {
  it("promotes an existing FAN to ADMIN and changes no other account field", async () => {
    const before = await fullRow(userId);

    const { code, output, disconnect } = await runInProcess(confirmed());

    expect(code).toBe(EXIT_OK);
    expect(output).toContain(`Target database: "${TEST_DB_NAME}"`);
    expect(output).toContain("FAN -> ADMIN");
    expect(disconnect).toHaveBeenCalledTimes(1);

    const after = await fullRow(userId);
    expect(after.role).toBe("ADMIN");
    expect(after.name).toBe(before.name);
    expect(after.email).toBe(before.email);
    expect(after.passwordHash).toBe(before.passwordHash);
    expect(after.createdAt).toEqual(before.createdAt);
    expect(after.id).toBe(before.id);
    // updatedAt is maintained by Prisma (@updatedAt) and legitimately advances.
    expect(after.updatedAt.getTime()).toBeGreaterThanOrEqual(before.updatedAt.getTime());
    expectNoSecrets(output);
  });

  it("an existing ADMIN is handled safely: exit 0 and no write at all", async () => {
    await prisma.user.update({ where: { id: userId }, data: { role: "ADMIN" } });
    const before = await fullRow(userId);

    const { code, output, disconnect } = await runInProcess(confirmed());

    expect(code).toBe(EXIT_OK);
    expect(output).toContain("already ADMIN. No changes made.");
    expect(disconnect).toHaveBeenCalledTimes(1);
    expect(await fullRow(userId)).toEqual(before); // updatedAt unchanged → no UPDATE ran
  });

  it("a nonexistent user: exit 1, no user created or changed", async () => {
    const before = await fullRow(userId);

    const { code, output, disconnect } = await runInProcess(confirmed("ghost@example.com"));

    expect(code).toBe(EXIT_FAILURE);
    expect(output).toContain("no user found with email ghost@example.com");
    expect(disconnect).toHaveBeenCalledTimes(1);
    expect(await prisma.user.count()).toBe(1);
    expect(await fullRow(userId)).toEqual(before);
  });

  it.each([
    ["missing entirely", () => ["--email", account.email]],
    ["missing the host", () => ["--email", account.email, "--confirm-database", TEST_DB_NAME]],
    ["missing the database", () => ["--email", account.email, "--confirm-host", TEST_DB_HOST]],
    ["the development database name", () => [...confirmed().slice(0, 2), "--confirm-database", "neondb", "--confirm-host", TEST_DB_HOST]],
    ["the right name in the wrong case", () => [...confirmed().slice(0, 2), "--confirm-database", TEST_DB_NAME.toUpperCase(), "--confirm-host", TEST_DB_HOST]],
    ["the right name on a different host", () => [...confirmed().slice(0, 4), "--confirm-host", "other-project.example.com"]],
    ["the right host in the wrong case", () => [...confirmed().slice(0, 4), "--confirm-host", TEST_DB_HOST.toUpperCase()]],
  ])("refuses when the confirmation is %s: exit 2, role unchanged", async (_label, makeArgv) => {
    const argv = makeArgv();
    const before = await fullRow(userId);

    const { code, disconnect } = await runInProcess(argv);

    expect(code).toBe(EXIT_USAGE);
    expect(disconnect).toHaveBeenCalledTimes(1);
    expect(await fullRow(userId)).toEqual(before);
  });

  it("only touches the targeted user", async () => {
    const other = await request(app)
      .post("/api/auth/signup")
      .send({ ...account, email: "other@example.com" })
      .expect(201);
    const otherBefore = await fullRow(other.body.user.id);

    expect((await runInProcess(confirmed())).code).toBe(EXIT_OK);

    expect(await fullRow(other.body.user.id)).toEqual(otherBefore);
    expect(await prisma.user.count({ where: { role: "ADMIN" } })).toBe(1);
  });
});

describe("subprocess (real CLI entry point)", () => {
  it("end to end: the same JWT gains admin access right after promotion", async () => {
    expect((await request(app).get("/api/admin/test").set("Authorization", `Bearer ${token}`)).status).toBe(403);

    const cli = runSubprocess(confirmed("  APURVA@Example.com "));
    expect(cli.code).toBe(EXIT_OK);
    expect(cli.output).toContain("FAN -> ADMIN");
    expectNoSecrets(cli.output);

    const adminRes = await request(app).get("/api/admin/test").set("Authorization", `Bearer ${token}`);
    expect(adminRes.status).toBe(200);
    expect(adminRes.body).toEqual({ status: "ok", access: "admin" });

    const me = await request(app).get("/api/auth/me").set("Authorization", `Bearer ${token}`);
    expect(me.body.user.role).toBe("ADMIN");
  });

  it("missing confirmation: exit 2, names the test database and host, changes nothing", async () => {
    const cli = runSubprocess(["--email", account.email]);

    expect(cli.code).toBe(EXIT_USAGE);
    expect(cli.output).toContain(`Target database: "${TEST_DB_NAME}" on host ${TEST_DB_HOST}`);
    expect(cli.output).toContain("confirmation of both the database name and host is required");
    expect(cli.output).toContain(`--confirm-database ${TEST_DB_NAME} --confirm-host ${TEST_DB_HOST}`);
    expectNoSecrets(cli.output);
    expect((await fullRow(userId)).role).toBe("FAN");
  });

  it("database confirmed but host missing: exit 2, changes nothing", async () => {
    const cli = runSubprocess(["--email", account.email, "--confirm-database", TEST_DB_NAME]);

    expect(cli.code).toBe(EXIT_USAGE);
    expect(cli.output).toContain("confirmation of both the database name and host is required");
    expect((await fullRow(userId)).role).toBe("FAN");
  });

  it("wrong database name: exit 2, changes nothing", async () => {
    const cli = runSubprocess([...confirmed().slice(0, 2), "--confirm-database", "neondb", "--confirm-host", TEST_DB_HOST]);

    expect(cli.code).toBe(EXIT_USAGE);
    expect(cli.output).toContain("--confirm-database does not match");
    expect((await fullRow(userId)).role).toBe("FAN");
  });

  it("right database name, wrong host (same-name database elsewhere): exit 2, changes nothing", async () => {
    const cli = runSubprocess([...confirmed().slice(0, 4), "--confirm-host", "other-project.example.com"]);

    expect(cli.code).toBe(EXIT_USAGE);
    expect(cli.output).toContain("--confirm-host does not match");
    expect(cli.output).not.toContain("other-project.example.com");
    expectNoSecrets(cli.output);
    expect((await fullRow(userId)).role).toBe("FAN");
  });

  it("missing / invalid email: exit 2 with usage", () => {
    for (const argv of [confirmed().slice(2), ["--email", "nope", ...confirmed().slice(2)]]) {
      const cli = runSubprocess(argv);
      expect(cli.code).toBe(EXIT_USAGE);
      expect(cli.output).toContain("Usage:");
    }
  });

  it("database unreachable: exit 1, generic error, no secrets", () => {
    const unreachable = `postgresql://cli:${"Unreach4bleSecret"}@127.0.0.1:1/${TEST_DB_NAME}`;
    // Confirm the unreachable target itself, so the run gets past confirmation.
    const cli = runSubprocess(
      ["--email", account.email, "--confirm-database", TEST_DB_NAME, "--confirm-host", "127.0.0.1"],
      { DATABASE_URL: unreachable },
    );

    expect(cli.code).toBe(EXIT_FAILURE);
    expect(cli.output).toContain("database operation failed");
    expect(cli.output).not.toContain("Unreach4bleSecret");
    expectNoSecrets(cli.output);
  });

  it("invalid configuration fails fast without printing values", () => {
    const cli = runSubprocess(confirmed(), { JWT_SECRET: "too-short-SECRETVALUE" });

    expect(cli.code).toBe(EXIT_FAILURE);
    expect(cli.output).toContain("JWT_SECRET must be at least 32 characters");
    expect(cli.output).not.toContain("too-short-SECRETVALUE");
  });
});
