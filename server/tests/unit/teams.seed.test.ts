import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { createDemoRoster, DEMO_TEAM_IDS, DEMO_TEAM_SIZE } from "../../src/modules/simulator/simulator.config.js";
import { DEMO_TEAMS } from "../../src/modules/teams/teams.demo.js";
import { findConflicts, SeedConflictError, seedDemoTeams, type SeedDatabase, type SeedTransaction } from "../../src/modules/teams/teams.seed.js";

const MIGRATION = readFileSync(
  new URL("../../prisma/migrations/20261226090000_add_teams_and_players/migration.sql", import.meta.url),
  "utf8",
);

/** The rows an INSERT INTO "<table>" (...) VALUES (...), ...; statement of the migration inserts. */
function insertedRows(table: string): string[][] {
  const statement = new RegExp(`INSERT INTO "${table}" \\([^)]*\\) VALUES([\\s\\S]*?);`).exec(MIGRATION);
  if (!statement) throw new Error(`no INSERT INTO "${table}" in the migration`);
  return [...statement[1]!.matchAll(/\(([^)]*)\)/g)].map((row) =>
    row[1]!.split(",").map((value) => value.trim().replace(/^'(.*)'$/, "$1")),
  );
}

describe("DEMO_TEAMS", () => {
  it("is exactly what the migration seeds (teams and players)", () => {
    expect(insertedRows("Team")).toEqual(DEMO_TEAMS.map((t) => [t.id, t.name, t.shortName]));
    expect(insertedRows("Player")).toEqual(DEMO_TEAMS.flatMap((t) => t.players.map((p) => [p.id, p.name, t.id, String(p.slot)])));
  });

  it("uses the fixed ids: team1/team2 and team1-p01..team2-p11", () => {
    expect(DEMO_TEAMS.map((t) => t.id)).toEqual([DEMO_TEAM_IDS.team1Id, DEMO_TEAM_IDS.team2Id]);
    expect(DEMO_TEAMS[0]!.players.map((p) => p.id)).toEqual(Array.from({ length: 11 }, (_, i) => `team1-p${String(i + 1).padStart(2, "0")}`));
    expect(DEMO_TEAMS[1]!.players.map((p) => p.id)).toEqual(Array.from({ length: 11 }, (_, i) => `team2-p${String(i + 1).padStart(2, "0")}`));
    expect(DEMO_TEAMS.every((t) => t.players.length === DEMO_TEAM_SIZE)).toBe(true);
  });

  it("names every player id the simulator can write (both innings' batters and bowlers)", () => {
    const known = new Set(DEMO_TEAMS.flatMap((t) => t.players.map((p) => p.id)));
    for (const innings of [1, 2]) {
      const roster = createDemoRoster(innings);
      for (const id of [...roster.battingOrder, ...roster.bowlers]) expect(known.has(id)).toBe(true);
    }
  });
});

describe("findConflicts", () => {
  it("accepts an empty table and the demo rows themselves", () => {
    expect(findConflicts(DEMO_TEAMS, [])).toEqual([]);
    const demoRows = DEMO_TEAMS.flatMap((t) => t.players.map((p) => ({ id: p.id, teamId: t.id, slot: p.slot })));
    expect(findConflicts(DEMO_TEAMS, demoRows)).toEqual([]);
  });

  it("reports a demo id on another team or slot, and a demo slot taken by another player", () => {
    // Both real problems: the id is on the wrong team, and it blocks team2-p03's slot.
    expect(findConflicts(DEMO_TEAMS, [{ id: "team1-p03", teamId: "team2", slot: 3 }])).toEqual([
      "player team1-p03 exists on team team2 slot 3, expected team1 slot 3",
      "slot 3 of team team2 is taken by player team1-p03",
    ]);
    expect(findConflicts(DEMO_TEAMS, [{ id: "custom-player", teamId: "team1", slot: 4 }])).toEqual([
      "slot 4 of team team1 is taken by player custom-player",
    ]);
  });
});

/** An in-memory Team/Player store behind the seed's Prisma surface. */
function memoryDb(initial: { teams?: string[]; players?: { id: string; teamId: string; slot: number; name?: string }[] } = {}) {
  const teams = new Map((initial.teams ?? []).map((id) => [id, { id, name: `existing ${id}`, shortName: "EX" }]));
  const players = new Map((initial.players ?? []).map((p) => [p.id, { name: `existing ${p.id}`, ...p }]));
  const writes = vi.fn();
  const tx: SeedTransaction = {
    team: {
      findMany: async ({ where }) => where.id.in.filter((id) => teams.has(id)).map((id) => ({ id })),
      createMany: async ({ data }) => {
        writes("team", data.map((t) => t.id));
        for (const t of data) {
          if (teams.has(t.id)) throw new Error(`duplicate team ${t.id}`); // like a unique violation
          teams.set(t.id, t);
        }
        return { count: data.length };
      },
    },
    player: {
      findMany: async ({ where }) => {
        const ids = new Set(where.OR.flatMap((c) => ("id" in c ? c.id.in : [])));
        const teamIds = new Set(where.OR.flatMap((c) => ("teamId" in c ? c.teamId.in : [])));
        return [...players.values()].filter((p) => ids.has(p.id) || teamIds.has(p.teamId)).map(({ id, teamId, slot }) => ({ id, teamId, slot }));
      },
      createMany: async ({ data }) => {
        writes("player", data.map((p) => p.id));
        for (const p of data) {
          if (players.has(p.id)) throw new Error(`duplicate player ${p.id}`); // like a unique violation
          players.set(p.id, p);
        }
        return { count: data.length };
      },
    },
  };
  const db: SeedDatabase = { $transaction: (fn) => fn(tx) };
  return { db, teams, players, writes };
}

describe("seedDemoTeams", () => {
  it("creates both teams and all 22 players on an empty database", async () => {
    const m = memoryDb();
    expect(await seedDemoTeams(m.db)).toEqual({ teamsCreated: 2, playersCreated: 22, teamsUnchanged: 0, playersUnchanged: 0 });
    expect(m.teams.get("team1")).toMatchObject({ name: "Coastal Comets", shortName: "COM" });
    expect(m.players.get("team2-p11")).toMatchObject({ name: "Pranav Shetty", teamId: "team2", slot: 11 });
  });

  it("is idempotent: a second run creates nothing, writes nothing, and leaves the rows as they are", async () => {
    const m = memoryDb();
    await seedDemoTeams(m.db);
    m.writes.mockClear();
    const before = structuredClone([...m.players.values()]);
    expect(await seedDemoTeams(m.db)).toEqual({ teamsCreated: 0, playersCreated: 0, teamsUnchanged: 2, playersUnchanged: 22 });
    expect([...m.players.values()]).toEqual(before);
    expect(m.players.size).toBe(22);
    expect(m.writes).not.toHaveBeenCalled();
  });

  it("never modifies an existing row (a renamed team keeps its name), and inserts only what is missing", async () => {
    const m = memoryDb({ teams: ["team1"], players: [{ id: "team1-p01", teamId: "team1", slot: 1, name: "Renamed by an operator" }] });
    expect(await seedDemoTeams(m.db)).toEqual({ teamsCreated: 1, playersCreated: 21, teamsUnchanged: 1, playersUnchanged: 1 });
    expect(m.writes).toHaveBeenCalledWith("team", ["team2"]);
    expect(m.writes.mock.calls.find((c) => c[0] === "player")![1]).not.toContain("team1-p01");
    expect(m.teams.get("team1")!.name).toBe("existing team1");
    expect(m.players.get("team1-p01")!.name).toBe("Renamed by an operator");
  });

  it("refuses, writing nothing, when an existing player conflicts", async () => {
    const m = memoryDb({ players: [{ id: "custom-player", teamId: "team1", slot: 7 }] });
    await expect(seedDemoTeams(m.db)).rejects.toThrow(SeedConflictError);
    expect(m.writes).not.toHaveBeenCalled();
    expect(m.players.get("custom-player")).toMatchObject({ teamId: "team1", slot: 7 }); // untouched
  });
});
