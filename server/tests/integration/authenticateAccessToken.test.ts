import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { AppError } from "../../src/errors/AppError.js";
import { authenticateAccessToken } from "../../src/lib/authenticateAccessToken.js";
import { signAccessToken } from "../../src/lib/jwt.js";
import { hashPassword } from "../../src/lib/password.js";
import { prisma, resetDatabase } from "../support/db.js";

/**
 * authenticateAccessToken against the dedicated TEST database (guarded), with
 * the real shared Prisma client and its global passwordHash omission.
 */
async function createUser(role: "FAN" | "ADMIN" = "FAN") {
  return prisma.user.create({
    data: { name: "Real User", email: `user-${Date.now()}@example.com`, passwordHash: await hashPassword("StrongPassword123"), role },
  });
}

beforeEach(async () => {
  await resetDatabase();
});

afterAll(async () => {
  await resetDatabase();
  await prisma.$disconnect();
});

describe("authenticateAccessToken (database)", () => {
  it("returns exactly { id, name, email, role } and never the password hash", async () => {
    const created = await createUser();
    const user = await authenticateAccessToken(signAccessToken(created.id));

    expect(user).toEqual({ id: created.id, name: "Real User", email: created.email, role: "FAN" });
    expect(Object.keys(user).sort()).toEqual(["email", "id", "name", "role"]);
    expect(user).not.toHaveProperty("passwordHash");
    // The hash really is stored: it is the lookup that leaves it out.
    const stored = await prisma.user.findUniqueOrThrow({ where: { id: created.id }, select: { passwordHash: true } });
    expect(stored.passwordHash).toMatch(/^\$2[aby]\$/);
  });

  it("reads the current role from the database, after the token was issued", async () => {
    const created = await createUser("FAN");
    const token = signAccessToken(created.id);
    expect((await authenticateAccessToken(token)).role).toBe("FAN");

    await prisma.user.update({ where: { id: created.id }, data: { role: "ADMIN" } });
    expect((await authenticateAccessToken(token)).role).toBe("ADMIN");
  });

  it("rejects a valid token once its user has been deleted", async () => {
    const created = await createUser();
    const token = signAccessToken(created.id);
    await prisma.user.delete({ where: { id: created.id } });

    const error = await authenticateAccessToken(token).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AppError);
    expect(error).toMatchObject({ status: 401, code: "UNAUTHENTICATED", message: "Invalid or expired access token" });
  });
});
