import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../../src/app.js";
import { verifyAccessToken } from "../../src/lib/jwt.js";
import { verifyPassword } from "../../src/lib/password.js";
import { prisma, resetDatabase } from "../support/db.js";

/**
 * POST /api/auth/signup against the dedicated TEST database.
 * The integration project's guard refuses to run unless DATABASE_URL in
 * .env.test names a *_test database distinct from development.
 */
const app = createApp();
const SIGNUP = "/api/auth/signup";

const valid = { name: "Apurva", email: "apurva@example.com", password: "StrongPassword123" };
const PUBLIC_USER_KEYS = ["createdAt", "email", "id", "name", "role"];

/** Reads the stored hash directly, opting in past the global omit. */
async function storedUser(email: string) {
  return prisma.user.findUnique({ where: { email }, omit: { passwordHash: false } });
}

beforeEach(async () => {
  await resetDatabase();
});

afterAll(async () => {
  await resetDatabase();
  await prisma.$disconnect();
});

describe("POST /api/auth/signup — success", () => {
  it("1. returns 201 with { token, user } where token is a valid JWT for the new user", async () => {
    const res = await request(app).post(SIGNUP).send(valid);

    expect(res.status).toBe(201);
    expect(Object.keys(res.body).sort()).toEqual(["token", "user"]);
    expect(typeof res.body.token).toBe("string");
    const claims = verifyAccessToken(res.body.token);
    expect(claims.sub).toBe(res.body.user.id);
    expect(claims.exp - claims.iat).toBe(24 * 3600);
  });

  it("2. returns a user with exactly the five public fields", async () => {
    const res = await request(app).post(SIGNUP).send(valid);

    expect(Object.keys(res.body.user).sort()).toEqual(PUBLIC_USER_KEYS);
    expect(res.body.user).toEqual({
      id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      name: "Apurva",
      email: "apurva@example.com",
      role: "FAN",
      createdAt: expect.any(String),
    });
    expect(Number.isNaN(Date.parse(res.body.user.createdAt))).toBe(false);
  });

  it("3. assigns the FAN role", async () => {
    const res = await request(app).post(SIGNUP).send(valid);

    expect(res.body.user.role).toBe("FAN");
    expect((await storedUser(valid.email))?.role).toBe("FAN");
  });

  it("4–6. stores a verifiable bcrypt hash, never the plain-text password", async () => {
    await request(app).post(SIGNUP).send(valid).expect(201);
    const user = await storedUser(valid.email);

    expect(user).not.toBeNull();
    // 4. bcrypt format: $2b$<cost>$<53 chars>
    expect(user!.passwordHash).toMatch(/^\$2b\$\d{2}\$[./A-Za-z0-9]{53}$/);
    // 5. the correct password verifies; a wrong one does not
    expect(await verifyPassword(valid.password, user!.passwordHash)).toBe(true);
    expect(await verifyPassword("WrongPassword123", user!.passwordHash)).toBe(false);
    // 6. the plain text is not stored anywhere in the row
    expect(user!.passwordHash).not.toBe(valid.password);
    expect(JSON.stringify(user)).not.toContain(valid.password);
  });

  it("7. never includes passwordHash (or the password) in the response", async () => {
    const res = await request(app).post(SIGNUP).send(valid);
    const raw = res.text;

    expect(raw).not.toContain("passwordHash");
    expect(raw).not.toContain("password");
    expect(raw).not.toContain(valid.password);
    expect(raw).not.toMatch(/\$2[aby]\$/);
  });

  it("8. ignores a client-supplied ADMIN role (and other unknown fields)", async () => {
    const res = await request(app)
      .post(SIGNUP)
      .send({ ...valid, role: "ADMIN", isAdmin: true, id: "attacker-chosen-id" });

    expect(res.status).toBe(201);
    expect(res.body.user.role).toBe("FAN");
    expect(res.body.user.id).not.toBe("attacker-chosen-id");
    const user = await storedUser(valid.email);
    expect(user?.role).toBe("FAN");
    expect(await prisma.user.count({ where: { role: "ADMIN" } })).toBe(0);
  });

  it("9. trims and lower-cases the email (and trims the name)", async () => {
    const res = await request(app)
      .post(SIGNUP)
      .send({ ...valid, name: "  Apurva  ", email: "  Apurva@Example.COM  " });

    expect(res.status).toBe(201);
    expect(res.body.user.email).toBe("apurva@example.com");
    expect(res.body.user.name).toBe("Apurva");
    expect(await storedUser("apurva@example.com")).not.toBeNull();
  });
});

describe("POST /api/auth/signup — duplicates", () => {
  it("10. returns 409 EMAIL_IN_USE for an existing email", async () => {
    await request(app).post(SIGNUP).send(valid).expect(201);
    const res = await request(app).post(SIGNUP).send({ ...valid, name: "Someone Else" });

    expect(res.status).toBe(409);
    expect(res.body).toEqual({
      error: { code: "EMAIL_IN_USE", message: "An account with this email already exists" },
    });
    expect(await prisma.user.count()).toBe(1);
  });

  it("11. rejects the same email with different casing / whitespace", async () => {
    await request(app).post(SIGNUP).send(valid).expect(201);
    const res = await request(app).post(SIGNUP).send({ ...valid, email: " APURVA@example.Com " });

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("EMAIL_IN_USE");
    expect(await prisma.user.count()).toBe(1);
  });

  it("handles concurrent duplicate signups: exactly one succeeds", async () => {
    const attempts = await Promise.all(
      Array.from({ length: 5 }, () => request(app).post(SIGNUP).send(valid)),
    );
    const statuses = attempts.map((r) => r.status).sort();

    expect(statuses).toEqual([201, 409, 409, 409, 409]);
    for (const r of attempts.filter((a) => a.status === 409)) {
      expect(r.body.error.code).toBe("EMAIL_IN_USE");
    }
    expect(await prisma.user.count()).toBe(1);
  });
});

describe("POST /api/auth/signup — validation", () => {
  it.each([
    ["name missing", { email: valid.email, password: valid.password }, "name"],
    ["name blank", { ...valid, name: "   " }, "name"],
    ["name too long", { ...valid, name: "a".repeat(101) }, "name"],
    ["email missing", { name: valid.name, password: valid.password }, "email"],
    ["email invalid", { ...valid, email: "not-an-email" }, "email"],
    ["email too long", { ...valid, email: `${"a".repeat(64)}@${"b".repeat(186)}.com` }, "email"],
    ["password missing", { name: valid.name, email: valid.email }, "password"],
    ["password too short", { ...valid, password: "1234567" }, "password"],
    ["password not a string", { ...valid, password: 12345678 }, "password"],
  ])("12. returns 400 VALIDATION_ERROR when %s", async (_label, body, field) => {
    const res = await request(app).post(SIGNUP).send(body);

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("VALIDATION_ERROR");
    expect(res.body.error.details.fieldErrors[field]).toBeDefined();
    expect(await prisma.user.count()).toBe(0);
  });

  it("13. accepts a 72-byte UTF-8 password and rejects 73 bytes", async () => {
    const password72 = "é".repeat(36);
    const password73 = `${"é".repeat(36)}a`;
    expect(Buffer.byteLength(password72, "utf8")).toBe(72);

    const ok = await request(app).post(SIGNUP).send({ ...valid, password: password72 });
    expect(ok.status).toBe(201);
    const user = await storedUser(valid.email);
    expect(await verifyPassword(password72, user!.passwordHash)).toBe(true);

    const tooLong = await request(app)
      .post(SIGNUP)
      .send({ ...valid, email: "other@example.com", password: password73 });
    expect(tooLong.status).toBe(400);
    expect(tooLong.body.error.details.fieldErrors.password).toBeDefined();
    expect(await storedUser("other@example.com")).toBeNull();
  });

  it("14. returns the agreed 400 format for malformed JSON", async () => {
    const res = await request(app)
      .post(SIGNUP)
      .set("Content-Type", "application/json")
      .send('{"name":"Apurva",');

    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      error: { code: "INVALID_JSON", message: "Request body is not valid JSON" },
    });
    expect(await prisma.user.count()).toBe(0);
  });
});
