import { describe, expect, it } from "vitest";
import { loginSchema, signupSchema } from "../../src/modules/auth/auth.schemas.js";

const valid = { name: "Apurva", email: "apurva@example.com", password: "StrongPassword123" };

/** "é" is 2 bytes in UTF-8: 36 of them = 72 bytes but only 36 characters. */
const PASSWORD_72_BYTES = "é".repeat(36);
const PASSWORD_73_BYTES = `${"é".repeat(36)}a`;

function fieldErrors(input: unknown): Record<string, string[] | undefined> {
  const result = signupSchema.safeParse(input);
  if (result.success) throw new Error("expected validation to fail");
  const errors: Record<string, string[]> = {};
  for (const issue of result.error.issues) {
    const key = String(issue.path[0] ?? "(root)");
    (errors[key] ??= []).push(issue.message);
  }
  return errors;
}

describe("signupSchema", () => {
  it("accepts a valid body", () => {
    expect(signupSchema.parse(valid)).toEqual(valid);
  });

  it("strips unknown fields, including a client-supplied role", () => {
    const parsed = signupSchema.parse({ ...valid, role: "ADMIN", isAdmin: true, id: "x" });
    expect(parsed).toEqual(valid);
    expect(parsed).not.toHaveProperty("role");
  });

  describe("name", () => {
    it("is trimmed", () => {
      expect(signupSchema.parse({ ...valid, name: "  Apurva  " }).name).toBe("Apurva");
    });

    it.each([
      ["missing", undefined],
      ["empty", ""],
      ["whitespace only", "   "],
      ["longer than 100 characters", "a".repeat(101)],
      ["not a string", 42],
    ])("rejects a name that is %s", (_label, name) => {
      expect(fieldErrors({ ...valid, name }).name).toBeDefined();
    });

    it("accepts exactly 100 characters", () => {
      expect(signupSchema.parse({ ...valid, name: "a".repeat(100) }).name).toHaveLength(100);
    });
  });

  describe("email", () => {
    it("is trimmed and lower-cased", () => {
      expect(signupSchema.parse({ ...valid, email: "  Apurva@Example.COM " }).email).toBe(
        "apurva@example.com",
      );
    });

    it.each([
      ["missing", undefined],
      ["empty", ""],
      ["without @", "apurva.example.com"],
      ["without domain", "apurva@"],
      ["containing spaces", "apu rva@example.com"],
      ["longer than 254 characters", `${"a".repeat(64)}@${"b".repeat(186)}.com`],
      ["not a string", 123],
    ])("rejects an email that is %s", (_label, email) => {
      expect(fieldErrors({ ...valid, email }).email).toBeDefined();
    });
  });

  describe("password", () => {
    it("is not trimmed", () => {
      expect(signupSchema.parse({ ...valid, password: "  spaced pass  " }).password).toBe(
        "  spaced pass  ",
      );
    });

    it("accepts exactly 8 characters and rejects 7", () => {
      expect(signupSchema.safeParse({ ...valid, password: "12345678" }).success).toBe(true);
      expect(fieldErrors({ ...valid, password: "1234567" }).password).toEqual([
        "Password must be at least 8 characters",
      ]);
    });

    it("counts characters, not UTF-16 units: 8 emoji are 8 characters", () => {
      expect(signupSchema.safeParse({ ...valid, password: "🏏".repeat(8) }).success).toBe(true);
      expect(signupSchema.safeParse({ ...valid, password: "🏏".repeat(7) }).success).toBe(false);
    });

    it("accepts 72 UTF-8 bytes and rejects 73", () => {
      expect(Buffer.byteLength(PASSWORD_72_BYTES, "utf8")).toBe(72);
      expect(Buffer.byteLength(PASSWORD_73_BYTES, "utf8")).toBe(73);
      expect(signupSchema.safeParse({ ...valid, password: PASSWORD_72_BYTES }).success).toBe(true);
      expect(fieldErrors({ ...valid, password: PASSWORD_73_BYTES }).password).toEqual([
        "Password must be at most 72 bytes when UTF-8 encoded",
      ]);
    });

    it("imposes no composition rules", () => {
      expect(signupSchema.safeParse({ ...valid, password: "alllowercase" }).success).toBe(true);
    });

    it.each([
      ["missing", undefined],
      ["not a string", 12345678],
    ])("rejects a password that is %s", (_label, password) => {
      expect(fieldErrors({ ...valid, password }).password).toBeDefined();
    });
  });

  it("rejects a non-object body", () => {
    expect(signupSchema.safeParse(null).success).toBe(false);
    expect(signupSchema.safeParse([valid]).success).toBe(false);
  });
});

describe("loginSchema", () => {
  const validLogin = { email: "apurva@example.com", password: "StrongPassword123" };

  it("accepts a valid body and strips unknown fields", () => {
    expect(loginSchema.parse({ ...validLogin, role: "ADMIN", name: "x" })).toEqual(validLogin);
  });

  it("trims and lower-cases the email", () => {
    expect(loginSchema.parse({ ...validLogin, email: "  Apurva@Example.COM " }).email).toBe(
      "apurva@example.com",
    );
  });

  it("does not trim the password", () => {
    expect(loginSchema.parse({ ...validLogin, password: "  pass word  " }).password).toBe(
      "  pass word  ",
    );
  });

  it("applies no minimum length or strength rules beyond non-empty", () => {
    expect(loginSchema.safeParse({ ...validLogin, password: "x" }).success).toBe(true);
    expect(loginSchema.safeParse({ ...validLogin, password: " " }).success).toBe(true);
  });

  it("accepts 72 UTF-8 bytes and rejects 73", () => {
    expect(loginSchema.safeParse({ ...validLogin, password: PASSWORD_72_BYTES }).success).toBe(true);
    expect(loginSchema.safeParse({ ...validLogin, password: PASSWORD_73_BYTES }).success).toBe(false);
  });

  it.each([
    ["email missing", { password: "x" }, "email"],
    ["email invalid", { email: "nope", password: "x" }, "email"],
    ["email not a string", { email: 1, password: "x" }, "email"],
    ["password missing", { email: "a@b.co" }, "password"],
    ["password empty", { email: "a@b.co", password: "" }, "password"],
    ["password not a string", { email: "a@b.co", password: 123 }, "password"],
  ])("rejects: %s", (_label, input, field) => {
    const result = loginSchema.safeParse(input);
    expect(result.success).toBe(false);
    expect(result.error!.issues.map((i) => i.path[0])).toContain(field);
  });

  it("rejects a non-object body", () => {
    expect(loginSchema.safeParse(undefined).success).toBe(false);
    expect(loginSchema.safeParse("email=a@b.co").success).toBe(false);
  });
});
