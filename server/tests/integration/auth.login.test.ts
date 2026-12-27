import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../../src/app.js";
import { verifyAccessToken } from "../../src/lib/jwt.js";
import { prisma, resetDatabase } from "../support/db.js";

/**
 * POST /api/auth/login against the dedicated TEST database (guarded).
 */
const app = createApp();
const SIGNUP = "/api/auth/signup";
const LOGIN = "/api/auth/login";

const account = { name: "Apurva", email: "apurva@example.com", password: "StrongPassword123" };
const PUBLIC_USER_KEYS = ["createdAt", "email", "id", "name", "role"];
const INVALID_CREDENTIALS = {
  error: { code: "INVALID_CREDENTIALS", message: "Invalid email or password" },
};

let registered: { id: string; createdAt: string };

beforeEach(async () => {
  await resetDatabase();
  const res = await request(app).post(SIGNUP).send(account).expect(201);
  registered = res.body.user;
});

afterAll(async () => {
  await resetDatabase();
  await prisma.$disconnect();
});

describe("POST /api/auth/login — success", () => {
  it("returns 200 with { token, user } and a valid JWT for that user", async () => {
    const res = await request(app)
      .post(LOGIN)
      .send({ email: account.email, password: account.password });

    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual(["token", "user"]);
    const claims = verifyAccessToken(res.body.token);
    expect(claims.sub).toBe(registered.id);
    expect(claims.exp - claims.iat).toBe(24 * 3600);
  });

  it("returns exactly the five public user fields, matching the stored user", async () => {
    const res = await request(app)
      .post(LOGIN)
      .send({ email: account.email, password: account.password });

    expect(Object.keys(res.body.user).sort()).toEqual(PUBLIC_USER_KEYS);
    expect(res.body.user).toEqual({
      id: registered.id,
      name: "Apurva",
      email: "apurva@example.com",
      role: "FAN",
      createdAt: registered.createdAt,
    });
  });

  it("never exposes passwordHash, the password or any bcrypt hash", async () => {
    const res = await request(app)
      .post(LOGIN)
      .send({ email: account.email, password: account.password });
    const raw = res.text;

    expect(raw).not.toContain("passwordHash");
    expect(raw).not.toContain("password");
    expect(raw).not.toContain(account.password);
    expect(raw).not.toMatch(/\$2[aby]\$/);
  });

  it("embeds no personal data in the JWT payload", async () => {
    const res = await request(app)
      .post(LOGIN)
      .send({ email: account.email, password: account.password });
    const payload = JSON.parse(
      Buffer.from(res.body.token.split(".")[1], "base64url").toString("utf8"),
    );

    expect(Object.keys(payload).sort()).toEqual(["aud", "exp", "iat", "iss", "sub"]);
    const serialized = JSON.stringify(payload);
    expect(serialized).not.toContain(account.email);
    expect(serialized).not.toContain(account.name);
    expect(serialized).not.toContain("FAN");
  });

  it.each([
    ["upper-case", "APURVA@EXAMPLE.COM"],
    ["mixed case", "Apurva@Example.Com"],
    ["surrounding whitespace", "  apurva@example.com  "],
    ["both", "  ApUrVa@ExAmPlE.cOm\t"],
  ])("accepts the email with %s", async (_label, email) => {
    const res = await request(app).post(LOGIN).send({ email, password: account.password });

    expect(res.status).toBe(200);
    expect(res.body.user.id).toBe(registered.id);
  });

  it("issues a fresh token each login that verifies independently", async () => {
    const first = await request(app).post(LOGIN).send(account);
    const second = await request(app).post(LOGIN).send(account);

    expect(verifyAccessToken(first.body.token).sub).toBe(registered.id);
    expect(verifyAccessToken(second.body.token).sub).toBe(registered.id);
  });
});

describe("POST /api/auth/login — failures", () => {
  it("returns 401 INVALID_CREDENTIALS for a wrong password", async () => {
    const res = await request(app)
      .post(LOGIN)
      .send({ email: account.email, password: "WrongPassword123" });

    expect(res.status).toBe(401);
    expect(res.body).toEqual(INVALID_CREDENTIALS);
  });

  it("does not trim the password: surrounding whitespace makes it wrong", async () => {
    const res = await request(app)
      .post(LOGIN)
      .send({ email: account.email, password: ` ${account.password} ` });

    expect(res.status).toBe(401);
  });

  it("returns the exact same response for an unknown email as for a wrong password", async () => {
    const wrongPassword = await request(app)
      .post(LOGIN)
      .send({ email: account.email, password: "WrongPassword123" });
    const unknownEmail = await request(app)
      .post(LOGIN)
      .send({ email: "nobody@example.com", password: "WrongPassword123" });

    expect(unknownEmail.status).toBe(wrongPassword.status);
    expect(unknownEmail.status).toBe(401);
    expect(unknownEmail.body).toEqual(wrongPassword.body);
    expect(unknownEmail.text).toBe(wrongPassword.text);
    expect(unknownEmail.headers["content-type"]).toBe(wrongPassword.headers["content-type"]);
    expect(unknownEmail.headers["content-length"]).toBe(wrongPassword.headers["content-length"]);
  });

  it("issues no token on failure", async () => {
    const res = await request(app)
      .post(LOGIN)
      .send({ email: account.email, password: "WrongPassword123" });

    expect(res.body).not.toHaveProperty("token");
    expect(res.body).not.toHaveProperty("user");
  });

  it.each([
    ["missing email", { password: account.password }, "email"],
    ["invalid email", { email: "not-an-email", password: account.password }, "email"],
    ["missing password", { email: account.email }, "password"],
    ["empty password", { email: account.email, password: "" }, "password"],
    ["non-string password", { email: account.email, password: 12345678 }, "password"],
  ])("returns 400 VALIDATION_ERROR for %s", async (_label, body, field) => {
    const res = await request(app).post(LOGIN).send(body);

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("VALIDATION_ERROR");
    expect(res.body.error.details.fieldErrors[field]).toBeDefined();
  });

  it("returns 400 INVALID_JSON for malformed JSON", async () => {
    const res = await request(app)
      .post(LOGIN)
      .set("Content-Type", "application/json")
      .send('{"email":"apurva@example.com",');

    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      error: { code: "INVALID_JSON", message: "Request body is not valid JSON" },
    });
  });

  it("cannot be used to change the role: extra fields are ignored", async () => {
    const res = await request(app).post(LOGIN).send({ ...account, role: "ADMIN" });

    expect(res.status).toBe(200);
    expect(res.body.user.role).toBe("FAN");
    expect((await prisma.user.findUnique({ where: { id: registered.id } }))?.role).toBe("FAN");
  });
});
