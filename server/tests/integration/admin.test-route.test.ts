import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../../src/app.js";
import { signAccessToken } from "../../src/lib/jwt.js";
import { requireAuthUser } from "../../src/middleware/authenticate.js";
import { adminRouter } from "../../src/modules/admin/admin.routes.js";
import { prisma, resetDatabase } from "../support/db.js";

/**
 * Simulates a FUTURE admin endpoint written with no per-route middleware.
 * Registered on the real adminRouter (module state is isolated per test
 * file), so it is covered only if the router-level guard protects it.
 */
const PROBE = "/api/admin/__future-route-probe";
adminRouter.get("/__future-route-probe", (req, res) => {
  res.status(200).json({ reached: true, role: requireAuthUser(req).role });
});

/**
 * GET /api/admin/test (authenticate → requireRole(ADMIN)) against the TEST
 * database (guarded). Promotion/demotion is done directly in the database,
 * standing in for the server-side admin process (Task 02.8).
 */
const app = createApp();
const ROUTE = "/api/admin/test";

const account = { name: "Apurva", email: "apurva@example.com", password: "StrongPassword123" };
const FORBIDDEN = {
  error: { code: "FORBIDDEN", message: "You do not have permission to perform this action" },
};
const OK = { status: "ok", access: "admin" };

let token: string;
let userId: string;

function get(authorization?: string) {
  const req = request(app).get(ROUTE);
  return authorization === undefined ? req : req.set("Authorization", authorization);
}

async function setRole(role: "FAN" | "ADMIN") {
  await prisma.user.update({ where: { id: userId }, data: { role } });
}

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

describe("GET /api/admin/test — authentication (401)", () => {
  it("no token", async () => {
    const res = await get();
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("UNAUTHENTICATED");
  });

  it.each([
    ["malformed header", () => `Token ${token}`],
    ["invalid token", () => "Bearer not-a-jwt"],
    ["tampered token", () => `Bearer ${token.slice(0, -4)}AAAA`],
    ["unknown user", () => `Bearer ${signAccessToken(randomUUID())}`],
  ])("%s", async (_label, header) => {
    const res = await get(header());
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("UNAUTHENTICATED");
  });

  it("authenticates before authorizing: an invalid token is 401, never 403", async () => {
    await setRole("ADMIN");
    const res = await get("Bearer not-a-jwt");
    expect(res.status).toBe(401);
  });
});

describe("GET /api/admin/test — authorization", () => {
  it("FAN is denied with 403 FORBIDDEN", async () => {
    const res = await get(`Bearer ${token}`);
    expect(res.status).toBe(403);
    expect(res.body).toEqual(FORBIDDEN);
  });

  it("ADMIN is allowed with 200 and a minimal body (no user data)", async () => {
    await setRole("ADMIN");
    const res = await get(`Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual(OK);
    expect(res.text).not.toContain(account.email);
    expect(res.text).not.toContain(userId);
    expect(res.text).not.toMatch(/password/i);
  });

  it("promotion takes effect immediately with the same token", async () => {
    expect((await get(`Bearer ${token}`)).status).toBe(403);

    await setRole("ADMIN");

    const after = await get(`Bearer ${token}`);
    expect(after.status).toBe(200);
    expect(after.body).toEqual(OK);
  });

  it("demotion takes effect immediately with the same token", async () => {
    await setRole("ADMIN");
    expect((await get(`Bearer ${token}`)).status).toBe(200);

    await setRole("FAN");

    const after = await get(`Bearer ${token}`);
    expect(after.status).toBe(403);
    expect(after.body).toEqual(FORBIDDEN);
  });

  it("an admin deleted after token issue is 401, not 200", async () => {
    await setRole("ADMIN");
    await prisma.user.delete({ where: { id: userId } });
    expect((await get(`Bearer ${token}`)).status).toBe(401);
  });

  it("client-supplied role headers and query parameters are ignored", async () => {
    const res = await request(app)
      .get(`${ROUTE}?role=ADMIN`)
      .set("Authorization", `Bearer ${token}`)
      .set("X-User-Role", "ADMIN")
      .set("X-Role", "ADMIN");

    expect(res.status).toBe(403);
    expect((await prisma.user.findUnique({ where: { id: userId } }))?.role).toBe("FAN");
  });
});

describe("admin router is protected by default (router-level guard)", () => {
  function call(path: string, authorization?: string, method: "get" | "post" | "delete" = "get") {
    const req = request(app)[method](path);
    return authorization === undefined ? req : req.set("Authorization", authorization);
  }

  it("a future route with no per-route middleware: no token → 401", async () => {
    const res = await call(PROBE);
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("UNAUTHENTICATED");
  });

  it("a future route with no per-route middleware: invalid token → 401", async () => {
    expect((await call(PROBE, "Bearer not-a-jwt")).status).toBe(401);
  });

  it("a future route with no per-route middleware: FAN → 403", async () => {
    const res = await call(PROBE, `Bearer ${token}`);
    expect(res.status).toBe(403);
    expect(res.body).toEqual(FORBIDDEN);
  });

  it("a future route with no per-route middleware: ADMIN → 200 with req.user from the DB", async () => {
    await setRole("ADMIN");
    const res = await call(PROBE, `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ reached: true, role: "ADMIN" });
  });

  it("the guard applies to every HTTP method", async () => {
    for (const method of ["post", "delete"] as const) {
      expect((await call(ROUTE, undefined, method)).status).toBe(401);
      expect((await call(ROUTE, `Bearer ${token}`, method)).status).toBe(403);
    }
  });

  it("unknown /api/admin paths: 401 without token, 403 for FAN, 404 only for ADMIN", async () => {
    const unknown = "/api/admin/does-not-exist";
    expect((await call(unknown)).status).toBe(401);
    expect((await call(unknown, `Bearer ${token}`)).status).toBe(403);

    await setRole("ADMIN");
    const res = await call(unknown, `Bearer ${token}`);
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("NOT_FOUND");
  });

  it("is scoped to /api/admin: a sibling path like /api/administrator is unaffected (404, no auth)", async () => {
    const res = await call("/api/administrator");
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("NOT_FOUND");
  });
});

describe("GET /api/admin/test — 401 vs 403 headers (audit D2)", () => {
  it("401s carry WWW-Authenticate: no token / invalid token / deleted user", async () => {
    const missing = await get();
    expect(missing.status).toBe(401);
    expect(missing.headers["www-authenticate"]).toBe('Bearer realm="krikbuzz-api"');

    const invalid = await get("Bearer not-a-jwt");
    expect(invalid.status).toBe(401);
    expect(invalid.headers["www-authenticate"]).toBe('Bearer realm="krikbuzz-api", error="invalid_token"');

    await prisma.user.delete({ where: { id: userId } });
    const deleted = await get(`Bearer ${token}`);
    expect(deleted.status).toBe(401);
    expect(deleted.headers["www-authenticate"]).toBe('Bearer realm="krikbuzz-api", error="invalid_token"');
  });

  it("FAN: 403 FORBIDDEN unchanged and WITHOUT WWW-Authenticate", async () => {
    const res = await get(`Bearer ${token}`);
    expect(res.status).toBe(403);
    expect(res.body).toEqual(FORBIDDEN);
    expect(res.headers["www-authenticate"]).toBeUndefined();
  });

  it("ADMIN: 200 unchanged and WITHOUT WWW-Authenticate", async () => {
    await setRole("ADMIN");
    const res = await get(`Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual(OK);
    expect(res.headers["www-authenticate"]).toBeUndefined();
  });
});

describe("regressions: public routes stay public", () => {
  it("health, signup and login need no token", async () => {
    expect((await request(app).get("/api/health")).body).toEqual({ status: "ok" });
    await request(app)
      .post("/api/auth/signup")
      .send({ ...account, email: "new@example.com" })
      .expect(201);
    await request(app)
      .post("/api/auth/login")
      .send({ email: "new@example.com", password: account.password })
      .expect(200);
  });

  it("/api/auth/me works for FAN and ADMIN alike (authentication only, no role check)", async () => {
    expect((await request(app).get("/api/auth/me").set("Authorization", `Bearer ${token}`)).status).toBe(200);
    await setRole("ADMIN");
    const res = await request(app).get("/api/auth/me").set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.user.role).toBe("ADMIN");
  });
});
