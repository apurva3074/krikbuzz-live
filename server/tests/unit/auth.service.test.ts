import { describe, expect, it } from "vitest";
import { toPublicUser } from "../../src/modules/auth/auth.service.js";
import type { PublicUser } from "../../src/modules/auth/auth.types.js";

describe("toPublicUser", () => {
  it("copies exactly the five allow-listed fields and nothing else", () => {
    const createdAt = new Date("2026-12-25T00:00:00.000Z");
    const row = {
      id: "user-1",
      name: "Apurva",
      email: "apurva@example.com",
      role: "FAN",
      createdAt,
      passwordHash: "$2b$10$shouldnevergetcopiedshouldnevergetcopiedshouldnever",
      updatedAt: createdAt,
      predictions: [],
    } as PublicUser;

    const result = toPublicUser(row);

    expect(Object.keys(result).sort()).toEqual(["createdAt", "email", "id", "name", "role"]);
    expect(result).toEqual({
      id: "user-1",
      name: "Apurva",
      email: "apurva@example.com",
      role: "FAN",
      createdAt,
    });
    expect(JSON.stringify(result)).not.toContain("passwordHash");
  });
});
