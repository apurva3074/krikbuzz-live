import request from "supertest";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../../src/app.js";
import { signAccessToken } from "../../src/lib/jwt.js";
import { hashPassword } from "../../src/lib/password.js";
import { toBallEvent } from "../../src/modules/realtime/realtime.messages.js";
import { DEMO_MATCH_ID } from "../../src/modules/simulator/simulator.config.js";
import { createSimulatorOrchestrator } from "../../src/modules/simulator/simulator.orchestrator.js";
import { createSeededRandom } from "../../src/modules/simulator/simulator.random.js";
import { createSimulatorRepository } from "../../src/modules/simulator/simulator.repository.js";
import { DEMO_TEAMS } from "../../src/modules/teams/teams.demo.js";
import { prisma, resetDatabase } from "../support/db.js";
import { seedHistory } from "../support/seed-history.js";
import { simulateMatch } from "../support/simulated-match.js";

/**
 * The REST match contract on the dedicated TEST database (guarded): the real
 * app, the real SQL, real users and JWTs, and a real orchestrator persisting
 * through the real repository.
 */
vi.setConfig({ testTimeout: 60_000 });

const repo = createSimulatorRepository(prisma);
/** The seeded player names (migration 20261226090000_add_teams_and_players). */
const NAMES = (() => {
  const byId = new Map(DEMO_TEAMS.flatMap((t) => t.players.map((p) => [p.id, p.name] as const)));
  return { nameOf: (id: string) => byId.get(id) ?? null };
})();
const range = (from: number, to: number) => Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => from + i);

async function tokenFor(role: "FAN" | "ADMIN"): Promise<string> {
  const user = await prisma.user.create({
    data: { name: role, email: `${role.toLowerCase()}-${Date.now()}@example.com`, passwordHash: await hashPassword("StrongPassword123") },
  });
  if (role === "ADMIN") await prisma.user.update({ where: { id: user.id }, data: { role: "ADMIN" } });
  return `Bearer ${signAccessToken(user.id)}`;
}

beforeEach(async () => {
  await resetDatabase();
});

afterAll(async () => {
  await resetDatabase();
  await prisma.$disconnect();
});

describe("GET /api/matches (PostgreSQL)", () => {
  it("returns an empty list on an empty database", async () => {
    const res = await request(createApp()).get("/api/matches");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ matches: [] });
  });

  it("returns each match with its persisted MatchState score", async () => {
    const match = simulateMatch({ matchId: "list-it", seed: 4, deliveries: 30 });
    await seedHistory(match, 30);
    const state = match.before[30] ?? match.current;
    const res = await request(createApp()).get("/api/matches");
    expect(res.status).toBe(200);
    expect(res.body.matches).toEqual([
      {
        id: "list-it",
        name: "Replay IT",
        status: "UPCOMING",
        venue: null,
        format: "T20",
        startsAt: null,
        teams: [], // a match created without teams
        battingTeamId: null,
        innings: state.innings,
        runs: state.runs,
        wickets: state.wickets,
        legalBalls: state.legalBalls,
        runRate: state.legalBalls === 0 ? 0 : Math.round(((state.runs * 6) / state.legalBalls) * 100) / 100,
        lastSeq: 30,
        latestResult: null,
      },
    ]);
  });

  it("reports null score fields for a match without a MatchState", async () => {
    await prisma.match.create({ data: { id: "bare-it", name: "Bare" } });
    const res = await request(createApp()).get("/api/matches");
    expect(res.body.matches).toEqual([
      {
        id: "bare-it",
        name: "Bare",
        status: "UPCOMING",
        venue: null,
        format: "T20",
        startsAt: null,
        teams: [],
        battingTeamId: null,
        innings: null,
        runs: null,
        wickets: null,
        legalBalls: null,
        runRate: null,
        lastSeq: null,
        latestResult: null,
      },
    ]);
  });
});

describe("match details and results (PostgreSQL)", () => {
  const scores = { team1Runs: 150, team1Wickets: 6, team1LegalBalls: 120, team2Runs: 151, team2Wickets: 6, team2LegalBalls: 110 };
  const win = { resultType: "WON_BY_WICKETS", winnerTeamId: "team2", margin: 4, summary: "Highland Hawks won by 4 wickets", ...scores } as const;

  it("lists venue, format, start and only the latest loop's result", async () => {
    const startsAt = new Date("2026-12-31T14:00:00.000Z");
    await prisma.match.create({
      data: { id: "done-it", name: "Done", status: "COMPLETED", venue: "Harbour Park", format: "ODI", startsAt, team1Id: "team1", team2Id: "team2" },
    });
    await prisma.matchResult.create({ data: { matchId: "done-it", loopNo: 1, resultType: "TIE", summary: "Match tied", ...scores } });
    await prisma.matchResult.create({ data: { matchId: "done-it", loopNo: 2, ...win } });

    const [match] = (await request(createApp()).get("/api/matches")).body.matches;
    expect(match).toMatchObject({
      id: "done-it",
      status: "COMPLETED",
      venue: "Harbour Park",
      format: "ODI",
      startsAt: "2026-12-31T14:00:00.000Z",
      latestResult: {
        loopNo: 2,
        resultType: "WON_BY_WICKETS",
        winnerTeamId: "team2",
        margin: 4,
        summary: "Highland Hawks won by 4 wickets",
        team1: { runs: 150, wickets: 6, legalBalls: 120 },
        team2: { runs: 151, wickets: 6, legalBalls: 110 },
      },
    });
  });

  it("rejects inconsistent results and blank venues in the database itself", async () => {
    await prisma.match.create({ data: { id: "bad-it", name: "Bad", team1Id: "team1", team2Id: "team2" } });
    const insert = (data: Record<string, unknown>) => prisma.matchResult.create({ data: { matchId: "bad-it", loopNo: 1, ...win, ...data } as never });
    await expect(insert({ resultType: "TIE" })).rejects.toThrow(); // a tie with a winner and margin
    await expect(insert({ winnerTeamId: null })).rejects.toThrow(); // a win without a winner
    await expect(insert({ margin: 0 })).rejects.toThrow(); // a win by nothing
    await expect(insert({ team1Wickets: 11 })).rejects.toThrow();
    await expect(insert({ loopNo: 0 })).rejects.toThrow();
    await expect(insert({ summary: "  " })).rejects.toThrow();
    await expect(prisma.match.update({ where: { id: "bad-it" }, data: { venue: " " } })).rejects.toThrow();
    expect(await prisma.matchResult.count()).toBe(0);
  });
});

describe("GET /api/matches/:id/balls (PostgreSQL)", () => {
  const LONG = simulateMatch({ matchId: "balls-it", seed: 8, deliveries: 1_200 });

  it("returns the complete history beyond one page, ascending, as ball events", async () => {
    await seedHistory(LONG, 1_200);
    const res = await request(createApp()).get("/api/matches/balls-it/balls");
    expect(res.status).toBe(200);
    expect(res.body.balls.map((b: { seq: number }) => b.seq)).toEqual(range(1, 1_200));
    expect(res.body.balls[0]).toEqual({ ...toBallEvent(LONG.deliveries[0]!, NAMES), commentary: null }); // with the players' names, no commentary yet
  });

  it("returns only the balls after since", async () => {
    await seedHistory(LONG, 50);
    const res = await request(createApp()).get("/api/matches/balls-it/balls?since=45");
    expect(res.body.balls.map((b: { seq: number }) => b.seq)).toEqual([46, 47, 48, 49, 50]);
  });

  it("returns an empty array for a match without balls", async () => {
    await repo.createMatchWithState({ matchId: "empty-it", name: "Empty" });
    expect((await request(createApp()).get("/api/matches/empty-it/balls")).body).toEqual({ balls: [] });
  });

  it("returns 404 for an unknown match and 400 for an invalid since", async () => {
    expect((await request(createApp()).get("/api/matches/no-such-match/balls")).status).toBe(404);
    await seedHistory(LONG, 5);
    expect((await request(createApp()).get("/api/matches/balls-it/balls?since=-3")).status).toBe(400);
  });
});

describe("POST /api/matches/:id/simulate (PostgreSQL)", () => {
  it("returns 401 without a token and 403 for a FAN, writing nothing", async () => {
    await repo.createMatchWithState({ matchId: DEMO_MATCH_ID, name: "Demo" });
    const app = createApp();
    expect((await request(app).post(`/api/matches/${DEMO_MATCH_ID}/simulate`)).status).toBe(401);
    expect((await request(app).post(`/api/matches/${DEMO_MATCH_ID}/simulate`).set("Authorization", await tokenFor("FAN"))).status).toBe(403);
    expect(await prisma.ball.count()).toBe(0);
  });

  it("returns 503 on an instance whose simulator is not running (not the leader)", async () => {
    await repo.createMatchWithState({ matchId: DEMO_MATCH_ID, name: "Demo" });
    const orchestrator = createSimulatorOrchestrator({ repository: repo, random: createSeededRandom(1), log: () => {} });
    const res = await request(createApp({ matches: { commands: orchestrator } }))
      .post(`/api/matches/${DEMO_MATCH_ID}/simulate`)
      .set("Authorization", await tokenFor("ADMIN"));
    expect(res.status).toBe(503);
    expect(await prisma.ball.count()).toBe(0);
  });

  it("lets an ADMIN bowl the next ball through the running simulator: 200, persisted, notified like any ball", async () => {
    const orchestrator = createSimulatorOrchestrator({
      repository: repo,
      random: createSeededRandom(5),
      timing: { tickIntervalMs: 3_600_000 }, // no scheduled tick during the test
      log: () => {},
    });
    const controller = new AbortController();
    const running = orchestrator.run(controller.signal);
    try {
      await vi.waitFor(() => expect(orchestrator.status).toBe("running"), { timeout: 20_000 });
      const app = createApp({ matches: { commands: orchestrator } });
      const admin = await tokenFor("ADMIN");

      const first = await request(app).post(`/api/matches/${DEMO_MATCH_ID}/simulate`).set("Authorization", admin);
      const second = await request(app).post(`/api/matches/${DEMO_MATCH_ID}/simulate`).set("Authorization", admin);
      expect(first.status).toBe(200);
      expect(first.body.ball).toMatchObject({ type: "ball", matchId: DEMO_MATCH_ID, seq: 1 });
      expect(second.body.ball.seq).toBe(2);

      const stored = await repo.loadDeliveriesAfter(DEMO_MATCH_ID, 0, 10);
      expect(stored.map((d) => toBallEvent(d, NAMES))).toEqual([first.body.ball, second.body.ball]);
      expect((await prisma.matchState.findUniqueOrThrow({ where: { matchId: DEMO_MATCH_ID } })).lastSeq).toBe(2);

      expect((await request(app).post("/api/matches/no-such-match/simulate").set("Authorization", admin)).status).toBe(404);
    } finally {
      controller.abort();
      await running;
    }
  });
});
