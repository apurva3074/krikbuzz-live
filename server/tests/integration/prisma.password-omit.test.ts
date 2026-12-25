import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "../../src/generated/prisma/client.js";
import { hashPassword, verifyPassword } from "../../src/lib/password.js";
import { prisma, resetDatabase } from "../support/db.js";

/**
 * Audit finding T1: the shared Prisma client (src/lib/prisma.ts) must omit
 * `passwordHash` from ordinary User queries by default.
 *
 * Application code always uses explicit `select`s, so nothing else exercises
 * the global omit. These tests run plain queries — no `select`, no `omit` —
 * against the TEST database (guarded) and assert the hash is absent.
 *
 * Hash values are only ever compared, never printed.
 */

const PASSWORD = "StrongPassword123";
const PUBLIC_FIELDS = ["createdAt", "email", "id", "name", "role", "updatedAt"];

/**
 * Control: a client WITHOUT the global omit, on the same test database.
 * It proves the column is populated, so the shared client's missing field is
 * caused by the omit and not by an empty or absent column.
 */
const unfilteredClient = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL });

let userId: string;

beforeEach(async () => {
  await resetDatabase();
  const created = await prisma.user.create({
    data: {
      name: "Apurva",
      email: "apurva@example.com",
      passwordHash: await hashPassword(PASSWORD),
    },
  });
  userId = created.id;
});

afterAll(async () => {
  await resetDatabase();
  await unfilteredClient.$disconnect();
  await prisma.$disconnect();
});

describe("shared Prisma client: passwordHash is omitted by default", () => {
  it("findFirst() without select/omit excludes passwordHash and keeps public fields", async () => {
    const user = await prisma.user.findFirst();

    expect(user).not.toBeNull();
    expect(user).not.toHaveProperty("passwordHash");
    expect(Object.keys(user!).sort()).toEqual(PUBLIC_FIELDS);
    expect(user).toMatchObject({
      id: userId,
      name: "Apurva",
      email: "apurva@example.com",
      role: "FAN",
    });
    expect(user!.createdAt).toBeInstanceOf(Date);

    // Compile-time guarantee too: if the global omit were removed, this
    // directive would become unused and `npm run typecheck` would fail.
    // @ts-expect-error passwordHash is globally omitted from User results
    expect(user!.passwordHash).toBeUndefined();
  });

  it("findUnique() and findMany() without select/omit also exclude it", async () => {
    const unique = await prisma.user.findUnique({ where: { id: userId } });
    const many = await prisma.user.findMany();

    expect(unique).not.toHaveProperty("passwordHash");
    expect(many).toHaveLength(1);
    expect(many[0]).not.toHaveProperty("passwordHash");
    expect(Object.keys(many[0]!).sort()).toEqual(PUBLIC_FIELDS);
  });

  it("write results (create / update) exclude it as well", async () => {
    const created = await prisma.user.create({
      data: { name: "Second", email: "second@example.com", passwordHash: await hashPassword(PASSWORD) },
    });
    const updated = await prisma.user.update({ where: { id: userId }, data: { name: "Renamed" } });

    expect(created).not.toHaveProperty("passwordHash");
    expect(updated).not.toHaveProperty("passwordHash");
    expect(updated.name).toBe("Renamed");
  });

  it("never serialises the hash: JSON of a plain query contains no bcrypt value", async () => {
    const serialized = JSON.stringify(await prisma.user.findMany());

    expect(serialized).not.toContain("passwordHash");
    expect(serialized).not.toMatch(/\$2[aby]\$/);
  });
});

describe("control: the hash exists and is reachable only by explicit opt-in", () => {
  it("a client without the global omit returns passwordHash for the same row", async () => {
    const raw = await unfilteredClient.user.findFirst({ where: { id: userId } });

    expect(raw).toHaveProperty("passwordHash");
    expect(raw!.passwordHash).toMatch(/^\$2b\$\d{2}\$[./A-Za-z0-9]{53}$/);
    expect(await verifyPassword(PASSWORD, raw!.passwordHash)).toBe(true);
  });

  it("the shared client returns it only with an explicit per-query opt-in", async () => {
    const optedIn = await prisma.user.findUnique({
      where: { id: userId },
      omit: { passwordHash: false },
    });

    expect(optedIn).toHaveProperty("passwordHash");
    expect(await verifyPassword(PASSWORD, optedIn!.passwordHash)).toBe(true);
  });
});
