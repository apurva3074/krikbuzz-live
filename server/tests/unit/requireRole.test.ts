import { randomUUID } from "node:crypto";
import express, { type Request, type Response } from "express";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Prisma is mocked so we can prove requireRole never touches the database.
const prismaUser = vi.hoisted(() => ({
  findUnique: vi.fn(),
  findFirst: vi.fn(),
  findMany: vi.fn(),
  update: vi.fn(),
}));
vi.mock("../../src/lib/prisma.js", () => ({ prisma: { user: prismaUser } }));

import { AppError } from "../../src/errors/AppError.js";
import { UserRole } from "../../src/generated/prisma/client.js";
import { errorHandler } from "../../src/middleware/errorHandler.js";
import { requireRole } from "../../src/middleware/requireRole.js";
import type { AuthUser } from "../../src/modules/auth/auth.types.js";

const FORBIDDEN = {
  error: { code: "FORBIDDEN", message: "You do not have permission to perform this action" },
};

function authUser(role: UserRole): AuthUser {
  return { id: randomUUID(), name: "Apurva", email: "apurva@example.com", role };
}

/** Calls the middleware directly with a stub request carrying `user`. */
function run(middleware: ReturnType<typeof requireRole>, user: AuthUser | undefined) {
  const req = { user, headers: {}, query: {}, body: {} } as unknown as Request;
  const res = {} as Response;
  const next = vi.fn();
  let thrown: unknown;
  try {
    middleware(req, res, next);
  } catch (error) {
    thrown = error;
  }
  return { next, thrown };
}

beforeEach(() => {
  for (const fn of Object.values(prismaUser)) fn.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("requireRole — direct invocation", () => {
  it("allowed role: calls next() exactly once with no error", () => {
    const { next, thrown } = run(requireRole(UserRole.ADMIN), authUser(UserRole.ADMIN));

    expect(thrown).toBeUndefined();
    expect(next).toHaveBeenCalledTimes(1);
    expect(next).toHaveBeenCalledWith();
  });

  it("disallowed role: throws 403 FORBIDDEN and does not call next()", () => {
    const { next, thrown } = run(requireRole(UserRole.ADMIN), authUser(UserRole.FAN));

    expect(thrown).toBeInstanceOf(AppError);
    expect((thrown as AppError).status).toBe(403);
    expect((thrown as AppError).code).toBe("FORBIDDEN");
    expect((thrown as AppError).message).toBe("You do not have permission to perform this action");
    expect(next).not.toHaveBeenCalled();
  });

  it("multiple allowed roles: every listed role passes", () => {
    const middleware = requireRole(UserRole.FAN, UserRole.ADMIN);

    for (const role of [UserRole.FAN, UserRole.ADMIN]) {
      const { next, thrown } = run(middleware, authUser(role));
      expect(thrown).toBeUndefined();
      expect(next).toHaveBeenCalledTimes(1);
    }
  });

  it("multiple allowed roles: a role outside the list is rejected", () => {
    const { next, thrown } = run(requireRole(UserRole.FAN), authUser(UserRole.ADMIN));

    expect((thrown as AppError).code).toBe("FORBIDDEN");
    expect(next).not.toHaveBeenCalled();
  });

  it("missing req.user (authenticate omitted): fails closed via requireAuthUser, not 403/next", () => {
    const { next, thrown } = run(requireRole(UserRole.ADMIN), undefined);

    expect(thrown).toBeInstanceOf(Error);
    expect(thrown).not.toBeInstanceOf(AppError); // → generic 500, not a client error
    expect((thrown as Error).message).toMatch(/without the authenticate middleware/);
    expect(next).not.toHaveBeenCalled();
  });

  it("ignores role values supplied in headers, query or body", () => {
    const req = {
      user: authUser(UserRole.FAN),
      headers: { "x-user-role": "ADMIN", "x-role": "ADMIN" },
      query: { role: "ADMIN" },
      body: { role: "ADMIN" },
    } as unknown as Request;
    const next = vi.fn();

    expect(() => requireRole(UserRole.ADMIN)(req, {} as Response, next)).toThrow(AppError);
    expect(next).not.toHaveBeenCalled();
  });

  it("never accesses the database", () => {
    run(requireRole(UserRole.ADMIN), authUser(UserRole.ADMIN));
    run(requireRole(UserRole.ADMIN), authUser(UserRole.FAN));
    run(requireRole(UserRole.ADMIN), undefined);

    for (const fn of Object.values(prismaUser)) expect(fn).not.toHaveBeenCalled();
  });

  it("refuses to be created with no roles (runtime guard behind the type)", () => {
    const untyped = requireRole as unknown as () => unknown;
    expect(() => untyped()).toThrow(/at least one allowed role/);
  });
});

describe("requireRole — through Express with the real error handler", () => {
  function appWith(user: AuthUser | undefined) {
    const app = express();
    app.use((req, _res, next) => {
      if (user) req.user = user;
      next();
    });
    app.get("/admin-only", requireRole(UserRole.ADMIN), (_req, res) => {
      res.json({ ok: true });
    });
    app.use(errorHandler);
    return app;
  }

  it("returns 200 for an allowed role", async () => {
    const res = await request(appWith(authUser(UserRole.ADMIN))).get("/admin-only");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
  });

  it("returns 403 with the standard error body for a disallowed role", async () => {
    const res = await request(appWith(authUser(UserRole.FAN))).get("/admin-only");
    expect(res.status).toBe(403);
    expect(res.body).toEqual(FORBIDDEN);
  });

  it("returns 500 INTERNAL_ERROR (fail closed) when authenticate is missing", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await request(appWith(undefined)).get("/admin-only");
    expect(res.status).toBe(500);
    expect(res.body).toEqual({
      error: { code: "INTERNAL_ERROR", message: "An unexpected error occurred" },
    });
  });
});
