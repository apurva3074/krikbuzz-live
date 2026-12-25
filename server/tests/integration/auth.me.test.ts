import { randomUUID } from "node:crypto";
import jwt from "jsonwebtoken";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../../src/app.js";
import { env } from "../../src/config/env.js";
import { JWT_AUDIENCE, JWT_ISSUER, signAccessToken } from "../../src/lib/jwt.js";
import { prisma, resetDatabase } from "../support/db.js";

/**
 * GET /api/auth/me (authenticate middleware) against the TEST database (guarded).
 */
const app = createApp();
const ME = "/api/auth/me";

const account = { name: "Apurva", email: "apurva@example.com", password: "StrongPassword123" };
const PUBLIC_USER_KEYS = ["createdAt", "email", "id", "name", "role"];
const MISSING = { error: { code: "UNAUTHENTICATED", message: "Authentication required" } };
const INVALID = { error: { code: "UNAUTHENTICATED", message: "Invalid or expired access token" } };

let token: string;
let user: { id: string; name: string; email: string; role: string; createdAt: string };

/** Signs a token with explicit options; `undefined` options are omitted. */
function craft(options: jwt.SignOptions, payload: object = {}, key = env.JWT_SECRET): string {
  const merged: jwt.SignOptions = {
    algorithm: "HS256",
    issuer: JWT_ISSUER,
    audience: JWT_AUDIENCE,
    subject: user.id,
    expiresIn: "1h",
    ...options,
  };
  const defined = Object.fromEntries(
    Object.entries(merged).filter(([, value]) => value !== undefined),
  ) as jwt.SignOptions;
  return jwt.sign(payload, key, defined);
}

function getMe(authorization?: string) {
  const req = request(app).get(ME);
  return authorization === undefined ? req : req.set("Authorization", authorization);
}

beforeEach(async () => {
  await resetDatabase();
  const res = await request(app).post("/api/auth/signup").send(account).expect(201);
  token = res.body.token;
  user = res.body.user;
});

afterAll(async () => {
  await resetDatabase();
  await prisma.$disconnect();
});

describe("GET /api/auth/me — authenticated", () => {
  it("1. returns 200 { user } for a valid token (from signup)", async () => {
    const res = await getMe(`Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(Object.keys(res.body)).toEqual(["user"]);
    expect(Object.keys(res.body.user).sort()).toEqual(PUBLIC_USER_KEYS);
    expect(res.body.user).toEqual(user);
  });

  it("1b. also works with a token from login", async () => {
    const login = await request(app)
      .post("/api/auth/login")
      .send({ email: account.email, password: account.password })
      .expect(200);
    const res = await getMe(`Bearer ${login.body.token}`);

    expect(res.status).toBe(200);
    expect(res.body.user.id).toBe(user.id);
  });

  it("8. never exposes passwordHash or any bcrypt hash", async () => {
    const res = await getMe(`Bearer ${token}`);

    expect(res.text).not.toContain("passwordHash");
    expect(res.text).not.toContain("password");
    expect(res.text).not.toMatch(/\$2[aby]\$/);
  });

  it("9. reads the role from the database, not from the token", async () => {
    // Token was issued while the user was FAN; promote directly in the DB.
    await prisma.user.update({ where: { id: user.id }, data: { role: "ADMIN" } });
    const promoted = await getMe(`Bearer ${token}`);
    expect(promoted.status).toBe(200);
    expect(promoted.body.user.role).toBe("ADMIN");

    // And demotion takes effect immediately on the same token.
    await prisma.user.update({ where: { id: user.id }, data: { role: "FAN" } });
    const demoted = await getMe(`Bearer ${token}`);
    expect(demoted.body.user.role).toBe("FAN");
  });

  it("9b. rejects a token that tries to carry its own role claim", async () => {
    const res = await getMe(`Bearer ${craft({}, { role: "ADMIN" })}`);

    expect(res.status).toBe(401);
    expect(res.body).toEqual(INVALID);
    expect((await prisma.user.findUnique({ where: { id: user.id } }))?.role).toBe("FAN");
  });

  it("ignores client-supplied identity headers and query parameters", async () => {
    const other = await request(app)
      .post("/api/auth/signup")
      .send({ ...account, email: "other@example.com" })
      .expect(201);

    const res = await request(app)
      .get(`${ME}?userId=${other.body.user.id}`)
      .set("Authorization", `Bearer ${token}`)
      .set("X-User-Id", other.body.user.id)
      .set("X-User-Role", "ADMIN");

    expect(res.status).toBe(200);
    expect(res.body.user.id).toBe(user.id);
    expect(res.body.user.role).toBe("FAN");
  });
});

describe("GET /api/auth/me — rejected with 401", () => {
  it("2. missing token", async () => {
    const res = await getMe();

    expect(res.status).toBe(401);
    expect(res.body).toEqual(MISSING);
    expect(res.headers["www-authenticate"]).toBe('Bearer realm="krikbuzz-api"');
  });

  it.each([
    ["Basic scheme", () => "Basic dXNlcjpwYXNz"],
    ["no scheme", () => token],
    ["empty Bearer", () => "Bearer "],
    ["extra segment", () => `Bearer ${token} extra`],
    ["double space", () => `Bearer  ${token}`],
  ])("3. malformed Bearer header: %s", async (_label, header) => {
    const res = await getMe(header());

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("UNAUTHENTICATED");
  });

  it("4. tampered token (payload swapped to another user, original signature)", async () => {
    const [header, , signature] = token.split(".");
    const now = Math.floor(Date.now() / 1000);
    const forgedPayload = Buffer.from(
      JSON.stringify({ sub: randomUUID(), iat: now, exp: now + 3600, iss: JWT_ISSUER, aud: JWT_AUDIENCE }),
    ).toString("base64url");
    const res = await getMe(`Bearer ${header}.${forgedPayload}.${signature}`);

    expect(res.status).toBe(401);
    expect(res.body).toEqual(INVALID);
    expect(res.headers["www-authenticate"]).toContain('error="invalid_token"');
  });

  it("5. expired token", async () => {
    const past = Math.floor(Date.now() / 1000) - 7200;
    const res = await getMe(`Bearer ${craft({ expiresIn: undefined }, { iat: past, exp: past + 3600 })}`);

    expect(res.status).toBe(401);
    expect(res.body).toEqual(INVALID);
  });

  it("6. token signed with the wrong secret", async () => {
    const res = await getMe(`Bearer ${craft({}, {}, "not-the-server-secret-but-long-enough-1234")}`);

    expect(res.status).toBe(401);
    expect(res.body).toEqual(INVALID);
  });

  it("7. token belonging to a deleted user", async () => {
    await prisma.user.delete({ where: { id: user.id } });
    const res = await getMe(`Bearer ${token}`);

    expect(res.status).toBe(401);
    expect(res.body).toEqual(INVALID);
  });

  it("valid signature for a user id that never existed", async () => {
    const res = await getMe(`Bearer ${signAccessToken(randomUUID())}`);

    expect(res.status).toBe(401);
    expect(res.body).toEqual(INVALID);
  });

  it("returns the identical body for every token failure", async () => {
    const past = Math.floor(Date.now() / 1000) - 7200;
    const failures = [
      craft({ expiresIn: undefined }, { iat: past, exp: past + 3600 }),
      craft({}, {}, "not-the-server-secret-but-long-enough-1234"),
      craft({ algorithm: "HS512" }),
      signAccessToken(randomUUID()),
      "garbage",
    ];
    for (const bad of failures) {
      const res = await getMe(`Bearer ${bad}`);
      expect(res.status).toBe(401);
      expect(res.text).toBe(JSON.stringify(INVALID));
    }
  });
});

describe("GET /api/auth/me — standardised 401 headers (audit D2)", () => {
  const MISSING_CHALLENGE = 'Bearer realm="krikbuzz-api"';
  const INVALID_CHALLENGE = 'Bearer realm="krikbuzz-api", error="invalid_token"';

  it("missing token: existing body + plain Bearer challenge", async () => {
    const res = await getMe();
    expect(res.status).toBe(401);
    expect(res.body).toEqual(MISSING);
    expect(res.headers["www-authenticate"]).toBe(MISSING_CHALLENGE);
  });

  it("malformed header (no Bearer token): treated as missing", async () => {
    const res = await getMe("Basic dXNlcjpwYXNz");
    expect(res.body).toEqual(MISSING);
    expect(res.headers["www-authenticate"]).toBe(MISSING_CHALLENGE);
  });

  it.each([
    ["garbage token", () => "garbage"],
    ["expired token", () => {
      const past = Math.floor(Date.now() / 1000) - 7200;
      return craft({ expiresIn: undefined }, { iat: past, exp: past + 3600 });
    }],
    ["wrong secret", () => craft({}, {}, "not-the-server-secret-but-long-enough-1234")],
  ])("invalid token (%s): existing body + invalid_token challenge", async (_label, make) => {
    const res = await getMe(`Bearer ${make()}`);
    expect(res.status).toBe(401);
    expect(res.body).toEqual(INVALID);
    expect(res.headers["www-authenticate"]).toBe(INVALID_CHALLENGE);
  });

  it("deleted user: existing body + invalid_token challenge, no user data", async () => {
    await prisma.user.delete({ where: { id: user.id } });
    const res = await getMe(`Bearer ${token}`);

    expect(res.status).toBe(401);
    expect(res.body).toEqual(INVALID);
    expect(res.headers["www-authenticate"]).toBe(INVALID_CHALLENGE);
    expect(res.text).not.toContain(user.id);
    expect(res.text).not.toContain(account.email);
  });

  it("success carries no WWW-Authenticate header", async () => {
    const res = await getMe(`Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.headers["www-authenticate"]).toBeUndefined();
  });
});

describe("regressions", () => {
  it("GET /api/health is unchanged and needs no token", async () => {
    const res = await request(app).get("/api/health");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "ok" });
  });

  it("signup and login remain public (no Authorization required)", async () => {
    await request(app)
      .post("/api/auth/signup")
      .send({ ...account, email: "new@example.com" })
      .expect(201);
    await request(app)
      .post("/api/auth/login")
      .send({ email: "new@example.com", password: account.password })
      .expect(200);
  });
});
