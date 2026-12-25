import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../../src/app.js";

/**
 * HTTP-level tests for requests that are rejected BEFORE any database access
 * (routing, body parsing, validation). The unit project's DATABASE_URL points
 * at an unroutable placeholder, so these can never touch a real database.
 */
const app = createApp();

const valid = { name: "Apurva", email: "apurva@example.com", password: "StrongPassword123" };

function expectErrorShape(body: unknown, code: string): void {
  expect(body).toEqual({
    error: expect.objectContaining({ code, message: expect.any(String) }),
  });
  expect(Object.keys((body as { error: object }).error).every((k) => ["code", "message", "details"].includes(k))).toBe(true);
}

describe("GET /api/health", () => {
  it("still returns 200 { status: 'ok' }", async () => {
    const res = await request(app).get("/api/health");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "ok" });
  });
});

describe("unknown routes", () => {
  it("return 404 NOT_FOUND in the standard error format", async () => {
    const res = await request(app).get("/api/does-not-exist");
    expect(res.status).toBe(404);
    expectErrorShape(res.body, "NOT_FOUND");
  });

  it("GET /api/auth/signup is not a route", async () => {
    const res = await request(app).get("/api/auth/signup");
    expect(res.status).toBe(404);
  });
});

describe("POST /api/auth/signup — rejected before reaching the database", () => {
  it("returns 400 INVALID_JSON for malformed JSON", async () => {
    const res = await request(app)
      .post("/api/auth/signup")
      .set("Content-Type", "application/json")
      .send('{"name": "Apurva", "email": ');
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      error: { code: "INVALID_JSON", message: "Request body is not valid JSON" },
    });
  });

  it("returns 413 PAYLOAD_TOO_LARGE for bodies over 10kb", async () => {
    const res = await request(app)
      .post("/api/auth/signup")
      .send({ ...valid, name: "a".repeat(11 * 1024) });
    expect(res.status).toBe(413);
    expectErrorShape(res.body, "PAYLOAD_TOO_LARGE");
  });

  it("returns 400 VALIDATION_ERROR with per-field messages", async () => {
    const res = await request(app)
      .post("/api/auth/signup")
      .send({ name: "  ", email: "not-an-email", password: "short" });
    expect(res.status).toBe(400);
    expectErrorShape(res.body, "VALIDATION_ERROR");
    const { fieldErrors } = res.body.error.details;
    expect(Object.keys(fieldErrors).sort()).toEqual(["email", "name", "password"]);
  });

  it("returns 400 when the body is missing or not JSON", async () => {
    const empty = await request(app).post("/api/auth/signup");
    expect(empty.status).toBe(400);
    expectErrorShape(empty.body, "VALIDATION_ERROR");

    const text = await request(app)
      .post("/api/auth/signup")
      .set("Content-Type", "text/plain")
      .send("name=Apurva");
    expect(text.status).toBe(400);
    expectErrorShape(text.body, "VALIDATION_ERROR");
  });

  it("rejects a 73-byte password with 400", async () => {
    const res = await request(app)
      .post("/api/auth/signup")
      .send({ ...valid, password: `${"é".repeat(36)}a` });
    expect(res.status).toBe(400);
    expect(res.body.error.details.fieldErrors.password).toEqual([
      "Password must be at most 72 bytes when UTF-8 encoded",
    ]);
  });

  it("never echoes the submitted password in a signup validation error", async () => {
    const secret = "S3cret-but-73-bytes-" + "é".repeat(27);
    const res = await request(app).post("/api/auth/signup").send({ ...valid, password: secret });
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).not.toContain("S3cret");
  });
});

describe("POST /api/auth/login — rejected before reaching the database", () => {
  it("returns 400 INVALID_JSON for malformed JSON", async () => {
    const res = await request(app)
      .post("/api/auth/login")
      .set("Content-Type", "application/json")
      .send('{"email": ');
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      error: { code: "INVALID_JSON", message: "Request body is not valid JSON" },
    });
  });

  it.each([
    ["empty object", {}, ["email", "password"]],
    ["invalid email", { email: "nope", password: "x" }, ["email"]],
    ["empty password", { email: "a@b.co", password: "" }, ["password"]],
    ["73-byte password", { email: "a@b.co", password: `${"é".repeat(36)}a` }, ["password"]],
  ])("returns 400 VALIDATION_ERROR for %s", async (_label, body, fields) => {
    const res = await request(app).post("/api/auth/login").send(body);
    expect(res.status).toBe(400);
    expectErrorShape(res.body, "VALIDATION_ERROR");
    expect(Object.keys(res.body.error.details.fieldErrors).sort()).toEqual(fields);
  });

  it("never echoes the submitted password in a login validation error", async () => {
    const res = await request(app)
      .post("/api/auth/login")
      .send({ email: "invalid", password: "Sup3rS3cretLoginPass" });
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).not.toContain("Sup3rS3cretLoginPass");
  });

  it("returns 400 VALIDATION_ERROR with a form-level error when no body is sent", async () => {
    const res = await request(app).post("/api/auth/login");
    expect(res.status).toBe(400);
    expectErrorShape(res.body, "VALIDATION_ERROR");
    expect(res.body.error.details.formErrors.length).toBeGreaterThan(0);
  });

  it("GET /api/auth/login is not a route", async () => {
    expect((await request(app).get("/api/auth/login")).status).toBe(404);
  });
});
