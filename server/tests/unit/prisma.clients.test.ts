import { describe, expect, it, vi } from "vitest";
import { databasePoolSummary, disconnectDatabases, prisma, simulatorPrisma } from "../../src/lib/prisma.js";

describe("database clients", () => {
  it("gives the simulator its own client, separate from the main one", () => {
    expect(simulatorPrisma).not.toBe(prisma);
  });

  it("summarises both pools with their sizes and sources only", () => {
    expect(databasePoolSummary).toEqual([
      "main pool: 10 connections (from configuration), 10 s acquire timeout (from configuration)",
      "simulator pool: 3 connections (from configuration), 10 s acquire timeout (from configuration)",
    ]);
    // The unit-test DATABASE_URL (vitest.config.ts) must not appear in any form.
    for (const secret of ["unit:unit", "127.0.0.1", "no_database_in_unit_tests", "postgresql://"]) {
      expect(databasePoolSummary.join("\n")).not.toContain(secret);
    }
  });

  it("disconnects every client, even when one of them fails", async () => {
    const order: string[] = [];
    const failing = { $disconnect: vi.fn(async () => { order.push("failing"); throw new Error("socket hang up"); }) };
    const healthy = { $disconnect: vi.fn(async () => { order.push("healthy"); }) };
    await expect(disconnectDatabases([failing, healthy])).resolves.toBeUndefined();
    expect(failing.$disconnect).toHaveBeenCalledTimes(1);
    expect(healthy.$disconnect).toHaveBeenCalledTimes(1);
    expect(order.sort()).toEqual(["failing", "healthy"]);
  });

  it("disconnects the real clients without them ever having connected", async () => {
    await expect(disconnectDatabases()).resolves.toBeUndefined();
  });
});
