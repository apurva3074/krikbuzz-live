import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import pg from "pg";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../../src/app.js";
import { DEMO_INNINGS_CONFIG, DEMO_MATCH_ID } from "../../src/modules/simulator/simulator.config.js";
import { toBallCreateData, toMatchStateCreateData } from "../../src/modules/simulator/simulator.mappers.js";
import { createSimulatorOrchestrator } from "../../src/modules/simulator/simulator.orchestrator.js";
import { createSeededRandom } from "../../src/modules/simulator/simulator.random.js";
import { createSimulatorRepository } from "../../src/modules/simulator/simulator.repository.js";
import { createPlayerDirectory } from "../../src/modules/teams/players.directory.js";
import { DEMO_TEAMS } from "../../src/modules/teams/teams.demo.js";
import { SeedConflictError, seedDemoTeams } from "../../src/modules/teams/teams.seed.js";
import { prisma, resetDatabase } from "../support/db.js";
import { directTestUrl } from "../support/direct-test-url.js";
import { seedHistory } from "../support/seed-history.js";
import { type SimulatedMatch, simulateMatch } from "../support/simulated-match.js";

/**
 * Team/Player integration on the dedicated TEST database (guarded).
 *
 * The migration tests never touch the test database's own schema: each runs
 * the migration SQL files into a fresh, uniquely named PostgreSQL schema
 * (search_path), checks it, and drops that schema again.
 */
vi.setConfig({ testTimeout: 90_000 });

const MIGRATIONS_DIR = new URL("../../prisma/migrations/", import.meta.url);
const MIGRATIONS = readdirSync(MIGRATIONS_DIR, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort();
const TEAMS_MIGRATION = "20261226090000_add_teams_and_players";
const migrationSql = (name: string) => readFileSync(new URL(`${name}/migration.sql`, MIGRATIONS_DIR), "utf8");
const NAME = new Map(DEMO_TEAMS.flatMap((t) => t.players.map((p) => [p.id, p.name] as const)));
const repo = createSimulatorRepository(prisma);

/** A pg client whose search_path is a new, empty schema; dropped by the returned cleanup. */
async function scratchSchema(): Promise<{ client: pg.Client; schema: string; drop: () => Promise<void> }> {
  const schema = `migration_it_${randomUUID().replaceAll("-", "")}`;
  const client = new pg.Client({ connectionString: directTestUrl(), application_name: "krikbuzz-migration-it" });
  await client.connect();
  await client.query(`CREATE SCHEMA "${schema}"`);
  await client.query(`SET search_path TO "${schema}"`);
  return {
    client,
    schema,
    drop: async () => {
      try {
        await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      } finally {
        await client.end();
      }
    },
  };
}

/** Inserts a Module 04-era demo match (no teams) with `count` balls and its state, through plain SQL. */
async function insertModule04Match(client: pg.Client, match: SimulatedMatch, count: number): Promise<void> {
  const matchId = match.deliveries[0]!.matchId;
  await client.query(`INSERT INTO "Match" ("id", "name", "status", "updatedAt") VALUES ($1, 'Demo', 'LIVE', now())`, [matchId]);
  for (const delivery of match.deliveries.slice(0, count)) {
    const row: Record<string, unknown> = { id: randomUUID(), ...toBallCreateData(delivery) };
    const columns = Object.keys(row);
    await client.query(
      `INSERT INTO "Ball" (${columns.map((c) => `"${c}"`).join(", ")}) VALUES (${columns.map((_, i) => `$${i + 1}`).join(", ")})`,
      Object.values(row),
    );
  }
  const state: Record<string, unknown> = { ...toMatchStateCreateData(match.before[count]!, DEMO_INNINGS_CONFIG), updatedAt: new Date() };
  const columns = Object.keys(state);
  await client.query(
    `INSERT INTO "MatchState" (${columns.map((c) => `"${c}"`).join(", ")}) VALUES (${columns.map((_, i) => `$${i + 1}`).join(", ")})`,
    Object.values(state),
  );
}

beforeEach(async () => {
  await resetDatabase(); // Match, MatchState, Ball, ...: never Team or Player (no foreign key points from them to Match)
});

afterAll(async () => {
  await seedDemoTeams(prisma); // leave the demo teams complete for every later test
  await resetDatabase();
  await prisma.$disconnect();
});

describe("migration 20261226090000_add_teams_and_players", () => {
  it("directly follows the Module 04 one, and precedes the later ones", () => {
    const teams = MIGRATIONS.indexOf(TEAMS_MIGRATION);
    expect(teams).toBeGreaterThan(0);
    expect(MIGRATIONS[teams - 1]).toBe("20261225082602_add_match_state_and_lossless_ball");
    expect(MIGRATIONS.slice(teams + 1)).toEqual([
      "20261227090000_add_prediction_settlement",
      "20261228090000_add_chat_message_seq",
      "20261229090000_add_chat_send_function",
      "20261230090000_add_match_details_and_results",
    ]);
  });

  it("applies to an empty database: teams, players, constraints, and no foreign key from ball history to players", async () => {
    const { client, schema, drop } = await scratchSchema();
    try {
      for (const name of MIGRATIONS) await client.query(migrationSql(name));

      const teams = await client.query(`SELECT "id", "name", "shortName" FROM "Team" ORDER BY "id"`);
      expect(teams.rows).toEqual(DEMO_TEAMS.map((t) => ({ id: t.id, name: t.name, shortName: t.shortName })));
      const players = await client.query(`SELECT "id", "name", "teamId", "slot" FROM "Player" ORDER BY "id"`);
      expect(players.rows).toEqual(DEMO_TEAMS.flatMap((t) => t.players.map((p) => ({ id: p.id, name: p.name, teamId: t.id, slot: p.slot }))));

      const constraints = await client.query(
        `SELECT conname FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace WHERE n.nspname = $1`,
        [schema],
      );
      const names = constraints.rows.map((r) => r.conname as string);
      for (const expected of [
        "Team_name_not_blank",
        "Player_name_not_blank",
        "Player_slot_range",
        "Player_teamId_fkey",
        "Match_team1Id_fkey",
        "Match_team2Id_fkey",
        "Match_teams_distinct",
      ]) {
        expect(names).toContain(expected);
      }
      const unique = await client.query(`SELECT indexname FROM pg_indexes WHERE schemaname = $1 AND indexname = 'Player_teamId_slot_key'`, [schema]);
      expect(unique.rowCount).toBe(1);

      // Nothing references Player: ball history and match state keep plain-text player ids.
      const intoPlayer = await client.query(`SELECT conname FROM pg_constraint WHERE confrelid = $1::regclass`, [`"${schema}"."Player"`]);
      expect(intoPlayer.rows).toEqual([]);

      // The constraints hold.
      await expect(client.query(`INSERT INTO "Player" ("id", "name", "teamId", "slot") VALUES ('x', 'X', 'no-team', 1)`)).rejects.toMatchObject({ code: "23503" });
      await expect(client.query(`INSERT INTO "Player" ("id", "name", "teamId", "slot") VALUES ('x', 'X', 'team1', 12)`)).rejects.toMatchObject({ code: "23514" });
      await expect(client.query(`INSERT INTO "Player" ("id", "name", "teamId", "slot") VALUES ('x', 'X', 'team1', 1)`)).rejects.toMatchObject({ code: "23505" });
      await expect(
        client.query(`INSERT INTO "Match" ("id", "name", "updatedAt", "team1Id", "team2Id") VALUES ('m', 'M', now(), 'team1', 'team1')`),
      ).rejects.toMatchObject({ code: "23514" });
    } finally {
      await drop();
    }
  });

  it("applies to a database with Module 04 data: links the demo match, changes no score, state or ball", async () => {
    const match = simulateMatch({ matchId: DEMO_MATCH_ID, seed: 31, deliveries: 160 });
    const other = simulateMatch({ matchId: "other-match", seed: 32, deliveries: 10 });
    const { client, drop } = await scratchSchema();
    try {
      // A Module 04 database: only the migrations before this one (later ones may depend on it).
      for (const name of MIGRATIONS.slice(0, MIGRATIONS.indexOf(TEAMS_MIGRATION))) await client.query(migrationSql(name));
      await insertModule04Match(client, match, 150);
      await insertModule04Match(client, other, 5);
      const snapshot = async () => ({
        state: (await client.query(`SELECT * FROM "MatchState" ORDER BY "matchId"`)).rows,
        balls: (await client.query(`SELECT * FROM "Ball" ORDER BY "matchId", "seq"`)).rows,
      });
      const before = await snapshot();

      await client.query(migrationSql(TEAMS_MIGRATION));

      expect(await snapshot()).toEqual(before); // every MatchState and Ball row exactly as it was
      const matches = await client.query(`SELECT "id", "team1Id", "team2Id" FROM "Match" ORDER BY "id"`);
      expect(matches.rows).toEqual([
        { id: DEMO_MATCH_ID, team1Id: "team1", team2Id: "team2" },
        { id: "other-match", team1Id: null, team2Id: null }, // only the demo match is linked
      ]);
      // Ball stays append-only.
      await expect(client.query(`UPDATE "Ball" SET "runsAfter" = "runsAfter" WHERE "matchId" = $1`, [DEMO_MATCH_ID])).rejects.toMatchObject({ code: "23001" });
    } finally {
      await drop();
    }
  });

  it("is applied to the test database itself (the demo teams are there)", async () => {
    expect(await prisma.team.count({ where: { id: { in: ["team1", "team2"] } } })).toBe(2);
    expect(await prisma.player.count({ where: { teamId: { in: ["team1", "team2"] } } })).toBe(22);
  });
});

describe("seedDemoTeams (PostgreSQL)", () => {
  it("can run twice without creating duplicates, and changes nothing on a seeded database", async () => {
    await seedDemoTeams(prisma);
    const before = await prisma.player.findMany({ orderBy: { id: "asc" } });
    expect(await seedDemoTeams(prisma)).toEqual({ teamsCreated: 0, playersCreated: 0, teamsUnchanged: 2, playersUnchanged: 22 });
    expect(await prisma.player.findMany({ orderBy: { id: "asc" } })).toEqual(before);
    expect(await prisma.team.count({ where: { id: { in: ["team1", "team2"] } } })).toBe(2);
    expect(await prisma.player.count({ where: { teamId: { in: ["team1", "team2"] } } })).toBe(22);
  });

  it("recreates a missing player, and refuses (writing nothing) when a user's player holds its slot", async () => {
    await seedDemoTeams(prisma);
    await prisma.player.delete({ where: { id: "team1-p05" } });
    await prisma.player.create({ data: { id: "user-created", name: "Someone Else", teamId: "team1", slot: 5 } });
    try {
      await expect(seedDemoTeams(prisma)).rejects.toThrow(SeedConflictError);
      expect(await prisma.player.findUnique({ where: { id: "user-created" } })).toMatchObject({ name: "Someone Else", slot: 5 });
      expect(await prisma.player.findUnique({ where: { id: "team1-p05" } })).toBeNull();
    } finally {
      await prisma.player.delete({ where: { id: "user-created" } });
    }
    expect(await seedDemoTeams(prisma)).toMatchObject({ playersCreated: 1, playersUnchanged: 21 });
    expect(await prisma.player.findUnique({ where: { id: "team1-p05" } })).toMatchObject({ name: NAME.get("team1-p05"), teamId: "team1", slot: 5 });
  });
});

describe("demo match teams through the simulator (PostgreSQL)", () => {
  async function runRecovery(): Promise<void> {
    const orchestrator = createSimulatorOrchestrator({
      repository: repo,
      random: createSeededRandom(4),
      timing: { tickIntervalMs: 3_600_000 }, // recovery only: no ball during the test
      log: () => {},
    });
    const controller = new AbortController();
    const done = orchestrator.run(controller.signal);
    await vi.waitFor(() => expect(orchestrator.status).toBe("running"), { timeout: 30_000 });
    controller.abort();
    await done;
  }

  it("creates a new demo match with team1 and team2", async () => {
    await runRecovery();
    expect(await prisma.match.findUniqueOrThrow({ where: { id: DEMO_MATCH_ID } })).toMatchObject({ team1Id: "team1", team2Id: "team2", status: "LIVE" });
  });

  it("gives an existing demo match its teams without losing history or score, and repeating it changes nothing", async () => {
    const match = simulateMatch({ matchId: DEMO_MATCH_ID, seed: 7, deliveries: 140 });
    await seedHistory(match, 130); // a Module 04-era match: no teams
    expect(await prisma.match.findUniqueOrThrow({ where: { id: DEMO_MATCH_ID } })).toMatchObject({ team1Id: null, team2Id: null });
    const state = await prisma.matchState.findUniqueOrThrow({ where: { matchId: DEMO_MATCH_ID } });
    const balls = await prisma.ball.findMany({ where: { matchId: DEMO_MATCH_ID }, orderBy: { seq: "asc" } });

    await runRecovery();
    await runRecovery();

    expect(await prisma.match.findUniqueOrThrow({ where: { id: DEMO_MATCH_ID } })).toMatchObject({ team1Id: "team1", team2Id: "team2" });
    expect(await prisma.matchState.findUniqueOrThrow({ where: { matchId: DEMO_MATCH_ID } })).toEqual(state);
    expect(await prisma.ball.findMany({ where: { matchId: DEMO_MATCH_ID }, orderBy: { seq: "asc" } })).toEqual(balls);
  });

  it("never overwrites an existing assignment", async () => {
    const match = simulateMatch({ matchId: DEMO_MATCH_ID, seed: 8, deliveries: 20 });
    await seedHistory(match, 10);
    await prisma.match.update({ where: { id: DEMO_MATCH_ID }, data: { team1Id: "team2", team2Id: "team1" } });
    await runRecovery();
    expect(await prisma.match.findUniqueOrThrow({ where: { id: DEMO_MATCH_ID } })).toMatchObject({ team1Id: "team2", team2Id: "team1" });
  });
});

describe("GET /api/matches teams and ball names (PostgreSQL)", () => {
  const MATCH = simulateMatch({ matchId: "named-it", seed: 12, deliveries: 400 });
  const firstInningsEnd = MATCH.inningsEnds[0]!; // index of the ball ending innings 1

  async function seedWithTeams(count: number): Promise<void> {
    await seedHistory(MATCH, count);
    await prisma.match.update({ where: { id: "named-it" }, data: { team1Id: "team1", team2Id: "team2" } });
  }

  it("returns both teams with names, and team 1 batting in innings 1", async () => {
    await seedWithTeams(10);
    const res = await request(createApp()).get("/api/matches");
    expect(res.body.matches).toHaveLength(1);
    expect(res.body.matches[0]).toMatchObject({
      innings: 1,
      battingTeamId: "team1",
      teams: [
        { id: "team1", name: "Coastal Comets", shortName: "COM", batting: true },
        { id: "team2", name: "Highland Hawks", shortName: "HAW", batting: false },
      ],
    });
  });

  it("reports team 2 batting in innings 2", async () => {
    await seedWithTeams(firstInningsEnd + 4);
    const [summary] = (await request(createApp()).get("/api/matches")).body.matches;
    expect(summary).toMatchObject({ innings: 2, battingTeamId: "team2" });
    expect(summary.teams.map((t: { id: string; batting: boolean }) => [t.id, t.batting])).toEqual([
      ["team1", false],
      ["team2", true],
    ]);
  });

  it("names striker, non-striker, bowler and every dismissed player in the ball history", async () => {
    await seedWithTeams(300);
    const res = await request(createApp()).get("/api/matches/named-it/balls");
    expect(res.body.balls).toHaveLength(300);
    for (const ball of res.body.balls) {
      expect(ball.strikerName).toBe(NAME.get(ball.strikerId));
      expect(ball.nonStrikerName).toBe(NAME.get(ball.nonStrikerId));
      expect(ball.bowlerName).toBe(NAME.get(ball.bowlerId));
      expect(ball.playerOutName).toBe(ball.playerOutId === null ? null : NAME.get(ball.playerOutId));
    }
    const wickets = res.body.balls.filter((b: { playerOutId: string | null }) => b.playerOutId !== null);
    expect(wickets.length).toBeGreaterThan(0);
    expect(wickets.every((b: { playerOutName: string | null }) => typeof b.playerOutName === "string")).toBe(true);
  });

  it("loads the names with one query per history read, then from the cache", async () => {
    await seedWithTeams(400);
    let lookups = 0;
    const players = createPlayerDirectory({
      player: {
        findMany: (args) => {
          lookups += 1;
          return prisma.player.findMany(args);
        },
      },
    });
    const res = await request(createApp({ matches: { players } })).get("/api/matches/named-it/balls");
    expect(res.body.balls).toHaveLength(400);
    expect(lookups).toBe(1);
    await request(createApp({ matches: { players } })).get("/api/matches/named-it/balls");
    expect(lookups).toBe(1); // cached
  });
});
