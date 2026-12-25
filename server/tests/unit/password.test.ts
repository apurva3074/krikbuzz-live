import { describe, expect, it } from "vitest";
import { hashPassword, verifyPassword } from "../../src/lib/password.js";

describe("password hashing", () => {
  it("produces a bcrypt hash using the configured BCRYPT_ROUNDS", async () => {
    const hash = await hashPassword("StrongPassword123");
    // Unit config sets BCRYPT_ROUNDS=10.
    expect(hash).toMatch(/^\$2b\$10\$[./A-Za-z0-9]{53}$/);
    expect(hash).not.toContain("StrongPassword123");
  });

  it("verifies the correct password and rejects a wrong one", async () => {
    const hash = await hashPassword("StrongPassword123");
    expect(await verifyPassword("StrongPassword123", hash)).toBe(true);
    expect(await verifyPassword("strongpassword123", hash)).toBe(false);
    expect(await verifyPassword("", hash)).toBe(false);
  });

  it("salts every hash: the same password hashes differently", async () => {
    const [a, b] = await Promise.all([hashPassword("same-password"), hashPassword("same-password")]);
    expect(a).not.toBe(b);
  });

  it("returns false for a missing hash (unknown user) after doing comparable bcrypt work", async () => {
    // Warm the lazily-created dummy hash so the timed calls compare like with like.
    await verifyPassword("warm-up", null);
    const hash = await hashPassword("StrongPassword123");

    const t0 = performance.now();
    expect(await verifyPassword("StrongPassword123", null)).toBe(false);
    const missingMs = performance.now() - t0;

    const t1 = performance.now();
    expect(await verifyPassword("WrongPassword123", hash)).toBe(false);
    const wrongMs = performance.now() - t1;

    // Both perform one bcrypt comparison at the same cost. Loose bound to
    // avoid flakiness: the "no user" path must not be dramatically faster.
    expect(missingMs).toBeGreaterThan(wrongMs * 0.3);
  });

  it("handles a 72-byte multi-byte password", async () => {
    const password = "é".repeat(36);
    const hash = await hashPassword(password);
    expect(await verifyPassword(password, hash)).toBe(true);
    expect(await verifyPassword("é".repeat(35), hash)).toBe(false);
  });
});
