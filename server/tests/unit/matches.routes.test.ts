import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Only authenticate's user lookup touches Prisma here; everything else is injected.
const findUnique = vi.hoisted(() => vi.fn());
vi.mock("../../src/lib/prisma.js", () => ({ prisma: { user: { findUnique } } }));

import { createApp } from "../../src/app.js";
import { Prisma } from "../../src/generated/prisma/client.js";
import { signAccessToken } from "../../src/lib/jwt.js";
import { type MatchCatalog, type MatchSummary, runRate, toMatchSummary } from "../../src/modules/matches/matches.catalog.js";
import type { MatchesRouterDeps } from "../../src/modules/matches/matches.routes.js";
import { toBallEvent } from "../../src/modules/realtime/realtime.messages.js";
import type { Delivery } from "../../src/modules/scoring/scoring.types.js";
import { DEMO_MATCH_ID } from "../../src/modules/simulator/simulator.config.js";
import { INT4_MAX } from "../../src/modules/simulator/simulator.innings.js";
import {
  createSimulatorOrchestrator,
  SimulatorCommandError,
  type SimulatorCommandCode,
  type SimulatorCommands,
} from "../../src/modules/simulator/simulator.orchestrator.js";
import { createSeededRandom } from "../../src/modules/simulator/simulator.random.js";
import { MAX_DELIVERY_PAGE_SIZE } from "../../src/modules/simulator/simulator.repository.js";
import { createPlayerDirectory } from "../../src/modules/teams/players.directory.js";
import { MemorySimulatorStore } from "../support/memory-simulator-store.js";
import { simulateMatch } from "../support/simulated-match.js";

const MATCH_ID = DEMO_MATCH_ID;
const HISTORY = simulateMatch({ matchId: MATCH_ID, seed: 11, deliveries: 2_500 }).deliveries;

const summary = (overrides: Partial<MatchSummary> = {}): MatchSummary => ({
  id: MATCH_ID,
  name: "Krikbuzz Live Demo Match",
  status: "LIVE",
  venue: "Krikbuzz Oval",
  format: "T20",
  startsAt: null,
  teams: [
    { id: "team1", name: "Coastal Comets", shortName: "COM", batting: true },
    { id: "team2", name: "Highland Hawks", shortName: "HAW", batting: false },
  ],
  battingTeamId: "team1",
  innings: 1,
  runs: 42,
  wickets: 2,
  legalBalls: 36,
  runRate: 7,
  lastSeq: 39,
  latestResult: null,
  ...overrides,
});

class FakeCatalog implements MatchCatalog {
  matches: MatchSummary[] = [summary()];
  existing = new Set([MATCH_ID, "other-match"]);
  failWith: unknown = null;
  async listMatches() {
    if (this.failWith) throw this.failWith;
    return this.matches;
  }
  async matchExists(matchId: string) {
    if (this.failWith) throw this.failWith;
    return this.existing.has(matchId);
  }
}

class FakeStore {
  balls: Delivery[] = HISTORY;
  readonly calls: { matchId: string; after: number; limit: number }[] = [];
  /** Awaited before each page; may hold or throw. */
  beforePage: ((after: number) => Promise<void> | void) | null = null;
  async loadDeliveriesAfter(matchId: string, after: number, limit: number): Promise<Delivery[]> {
    this.calls.push({ matchId, after, limit });
    await this.beforePage?.(after);
    return this.balls.filter((b) => b.matchId === matchId && b.seq > after).slice(0, limit);
  }
}

const poolTimeout = () =>
  new Prisma.PrismaClientKnownRequestError("Timed out fetching a new connection from the connection pool.", {
    code: "P2024",
    clientVersion: "6.19.3",
  });

let catalog: FakeCatalog;
let store: FakeStore;

function app(overrides: Partial<MatchesRouterDeps> = {}) {
  return createApp({ matches: { catalog, store, commands: null, ...overrides } });
}

/** A Bearer token whose user (as authenticate loads it) has `role`. */
function tokenFor(role: "FAN" | "ADMIN"): string {
  const id = randomUUID();
  findUnique.mockImplementation(async (args: { where: { id: string } }) =>
    args.where.id === id ? { id, name: "U", email: "u@example.com", role } : null,
  );
  return `Bearer ${signAccessToken(id)}`;
}

function fakeCommands(result: Delivery | SimulatorCommandCode): SimulatorCommands & { requestDelivery: ReturnType<typeof vi.fn> } {
  return {
    matchId: MATCH_ID,
    requestDelivery: vi.fn(async () => {
      if (typeof result === "string") throw new SimulatorCommandError(result, "test");
      return result;
    }),
  };
}

beforeEach(() => {
  catalog = new FakeCatalog();
  store = new FakeStore();
  findUnique.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("GET /api/matches", () => {
  it("is public and returns every match with its persisted score", async () => {
    const res = await request(app()).get("/api/matches");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ matches: [summary()] });
    expect(findUnique).not.toHaveBeenCalled(); // no authentication lookup
  });

  it("returns an empty list when there are no matches", async () => {
    catalog.matches = [];
    const res = await request(app()).get("/api/matches");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ matches: [] });
  });

  it("sheds with 503 and Retry-After when the pool is exhausted", async () => {
    catalog.failWith = poolTimeout();
    const res = await request(app()).get("/api/matches");
    expect(res.status).toBe(503);
    expect(res.headers["retry-after"]).toBe("5");
    expect(res.body.error.code).toBe("SERVICE_UNAVAILABLE");
  });

  it("returns 500 without details for any other database failure", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    catalog.failWith = new Error("connection refused to db.example.internal");
    const res = await request(app()).get("/api/matches");
    expect(res.status).toBe(500);
    expect(res.text).not.toContain("db.example.internal");
  });
});

describe("match summaries", () => {
  const teams = {
    team1Id: "team1",
    team1Name: "Coastal Comets",
    team1ShortName: "COM",
    team2Id: "team2",
    team2Name: "Highland Hawks",
    team2ShortName: "HAW",
  };
  const noTeams = { team1Id: null, team1Name: null, team1ShortName: null, team2Id: null, team2Name: null, team2ShortName: null };
  const state = { innings: 2, runs: 77, wickets: 3, legalBalls: 50, lastSeq: 120 };
  const noState = { innings: null, runs: null, wickets: null, legalBalls: null, lastSeq: null };
  const details = { venue: "Krikbuzz Oval", format: "T20", startsAt: null };
  const noResult = {
    resultLoopNo: null,
    resultType: null,
    resultWinnerTeamId: null,
    resultMargin: null,
    resultSummary: null,
    resultTeam1Runs: null,
    resultTeam1Wickets: null,
    resultTeam1LegalBalls: null,
    resultTeam2Runs: null,
    resultTeam2Wickets: null,
    resultTeam2LegalBalls: null,
  };
  const totals = {
    resultTeam1Runs: 118,
    resultTeam1Wickets: 7,
    resultTeam1LegalBalls: 60,
    resultTeam2Runs: 121,
    resultTeam2Wickets: 6,
    resultTeam2LegalBalls: 57,
  };
  const expectedTotals = { team1: { runs: 118, wickets: 7, legalBalls: 60 }, team2: { runs: 121, wickets: 6, legalBalls: 57 } };
  const row = { id: "m", name: "M", status: "LIVE", ...details, ...teams, ...state, ...noResult };

  it("maps persisted columns and derives the run rate (runs per six legal balls, 2 decimals)", () => {
    expect(toMatchSummary(row)).toEqual({
      id: "m",
      name: "M",
      status: "LIVE",
      ...details,
      teams: [
        { id: "team1", name: "Coastal Comets", shortName: "COM", batting: false },
        { id: "team2", name: "Highland Hawks", shortName: "HAW", batting: true },
      ],
      battingTeamId: "team2",
      ...state,
      runRate: 9.24,
      latestResult: null,
    });
    expect(runRate(0, 0)).toBe(0);
    expect(runRate(10, 6)).toBe(10);
    expect(runRate(7, 4)).toBe(10.5);
  });

  it.each([
    [1, "team1"],
    [2, "team2"],
    [3, "team1"],
  ])("in innings %i the batting side is %s (team 1 in odd innings, team 2 in even ones)", (innings, batting) => {
    const summary = toMatchSummary({ ...row, innings });
    expect(summary.battingTeamId).toBe(batting);
    expect(summary.teams.filter((t) => t.batting).map((t) => t.id)).toEqual([batting]);
  });

  it("reports null score fields and no batting side (never invented) for a match without a MatchState", () => {
    const summaryOf = toMatchSummary({ ...row, ...noState });
    expect(summaryOf).toMatchObject({ innings: null, runs: null, wickets: null, legalBalls: null, runRate: null, lastSeq: null, battingTeamId: null });
    expect(summaryOf.teams.map((t) => [t.id, t.batting])).toEqual([
      ["team1", false],
      ["team2", false],
    ]);
  });

  it("reports a scheduled start as ISO 8601 and the latest completed result", () => {
    const startsAt = new Date("2026-12-31T14:00:00.000Z");
    const won = toMatchSummary({
      ...row,
      startsAt,
      resultLoopNo: 3,
      resultType: "WON_BY_WICKETS",
      resultWinnerTeamId: "team2",
      resultMargin: 4,
      resultSummary: "Highland Hawks won by 4 wickets",
      ...totals,
    });
    expect(won.startsAt).toBe("2026-12-31T14:00:00.000Z");
    expect(won.latestResult).toEqual({
      loopNo: 3,
      resultType: "WON_BY_WICKETS",
      winnerTeamId: "team2",
      margin: 4,
      summary: "Highland Hawks won by 4 wickets",
      ...expectedTotals,
    });
    const tie = toMatchSummary({ ...row, resultLoopNo: 1, resultType: "TIE", resultSummary: "Match tied", ...totals });
    expect(tie.latestResult).toEqual({ loopNo: 1, resultType: "TIE", winnerTeamId: null, margin: null, summary: "Match tied", ...expectedTotals });
  });

  it("lists no teams for a match without them, and only the side that exists for a partial one", () => {
    expect(toMatchSummary({ ...row, ...noTeams })).toMatchObject({ teams: [], battingTeamId: null });
    const onlyTeam1 = toMatchSummary({ ...row, team2Id: null, team2Name: null, team2ShortName: null }); // innings 2: team 2 bats
    expect(onlyTeam1.teams.map((t) => t.id)).toEqual(["team1"]);
    expect(onlyTeam1.battingTeamId).toBeNull();
  });
});

describe("GET /api/matches/:id/balls", () => {
  const seqs = (body: { balls: { seq: number }[] }) => body.balls.map((b) => b.seq);
  const range = (from: number, to: number) => Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => from + i);

  it("is public; without since it returns every ball from seq 1, ascending, as ball events", async () => {
    store.balls = HISTORY.slice(0, 30);
    const res = await request(app()).get(`/api/matches/${MATCH_ID}/balls`);
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toMatch(/^application\/json/);
    expect(seqs(res.body)).toEqual(range(1, 30));
    expect(res.body.balls[0]).toEqual({ ...toBallEvent(HISTORY[0]!), commentary: null });
    expect(res.body.balls.every((b: { type: string; seq: unknown }) => b.type === "ball" && Number.isInteger(b.seq))).toBe(true);
    expect(findUnique).not.toHaveBeenCalled();
  });

  it("returns only the balls with seq greater than since", async () => {
    store.balls = HISTORY.slice(0, 30);
    const res = await request(app()).get(`/api/matches/${MATCH_ID}/balls?since=25`);
    expect(seqs(res.body)).toEqual([26, 27, 28, 29, 30]);
    expect(store.calls[0]).toEqual({ matchId: MATCH_ID, after: 25, limit: MAX_DELIVERY_PAGE_SIZE });
  });

  it("returns the complete history across pages, without a limit or truncation", async () => {
    const res = await request(app()).get(`/api/matches/${MATCH_ID}/balls?since=0`);
    expect(res.status).toBe(200);
    expect(seqs(res.body)).toEqual(range(1, 2_500));
    expect(store.calls.map((c) => c.after)).toEqual([0, 1_000, 2_000]);
    expect(store.calls.every((c) => c.limit === MAX_DELIVERY_PAGE_SIZE)).toBe(true);
  });

  it("handles a history of exactly one page (the next, empty page ends it)", async () => {
    store.balls = HISTORY.slice(0, MAX_DELIVERY_PAGE_SIZE);
    const res = await request(app()).get(`/api/matches/${MATCH_ID}/balls`);
    expect(seqs(res.body)).toEqual(range(1, MAX_DELIVERY_PAGE_SIZE));
    expect(store.calls.map((c) => c.after)).toEqual([0, MAX_DELIVERY_PAGE_SIZE]);
    expect(() => JSON.parse(res.text)).not.toThrow();
  });

  it("returns an empty array for a match with no balls, and for since at or beyond the last ball", async () => {
    store.balls = [];
    expect((await request(app()).get(`/api/matches/${MATCH_ID}/balls`)).body).toEqual({ balls: [] });
    store.balls = HISTORY.slice(0, 10);
    expect((await request(app()).get(`/api/matches/${MATCH_ID}/balls?since=10`)).body).toEqual({ balls: [] });
    expect((await request(app()).get(`/api/matches/${MATCH_ID}/balls?since=999`)).body).toEqual({ balls: [] });
  });

  it("returns 404 for an unknown match, without reading any ball", async () => {
    const res = await request(app()).get("/api/matches/no-such-match/balls");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: { code: "NOT_FOUND", message: "Match not found" } });
    expect(store.calls).toEqual([]);
  });

  it.each([
    ["negative", "since=-1"],
    ["fractional", "since=1.5"],
    ["non-numeric", "since=abc"],
    ["empty", "since="],
    ["leading zeros", "since=007"],
    ["above INT4", `since=${INT4_MAX + 1}`],
    ["repeated", "since=1&since=2"],
    ["exponent", "since=1e3"],
  ])("rejects a %s since with 400 before any database read", async (_label, query) => {
    const res = await request(app()).get(`/api/matches/${MATCH_ID}/balls?${query}`);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("VALIDATION_ERROR");
    expect(store.calls).toEqual([]);
  });

  it("accepts since = INT4_MAX", async () => {
    expect((await request(app()).get(`/api/matches/${MATCH_ID}/balls?since=${INT4_MAX}`)).status).toBe(200);
  });

  it("rejects a match id over 64 characters with 400", async () => {
    expect((await request(app()).get(`/api/matches/${"m".repeat(65)}/balls`)).status).toBe(400);
  });

  it("answers a gap in the first page with an ordinary 500, never a shortened list", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    store.balls = HISTORY.slice(0, 30).filter((b) => b.seq !== 12);
    const res = await request(app()).get(`/api/matches/${MATCH_ID}/balls`);
    expect(res.status).toBe(500);
    expect(res.body.error.code).toBe("INTERNAL_ERROR");
  });

  it("aborts the response (incomplete JSON) on a gap in a later page, never ending the array early", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    store.balls = HISTORY.filter((b) => b.seq !== 1_500);
    const outcome = await request(app())
      .get(`/api/matches/${MATCH_ID}/balls`)
      .buffer(true)
      .parse((res, done) => {
        let text = "";
        res.on("data", (chunk: Buffer) => (text += chunk.toString()));
        res.on("end", () => done(null, text));
        res.on("error", (error) => done(error, text));
        res.on("aborted", () => done(new Error("aborted"), text));
      })
      .then(
        (res) => ({ completed: true, body: String(res.body) }),
        () => ({ completed: false, body: "" }),
      );
    if (outcome.completed) {
      // Whatever arrived must not parse as a complete (shortened) response.
      expect(() => JSON.parse(outcome.body)).toThrow();
    }
    expect(log.mock.calls.flat().join(" ")).toContain("aborted mid-stream");
  });

  it("sheds history reads beyond the concurrency limit with 503 and Retry-After", async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    store.beforePage = (after) => (after === 0 ? held : undefined);
    const server = app({ maxConcurrentHistoryReads: 1 });
    const first = request(server).get(`/api/matches/${MATCH_ID}/balls`).then((r) => r);
    await vi.waitFor(() => expect(store.calls).toHaveLength(1));

    const second = await request(server).get(`/api/matches/${MATCH_ID}/balls`);
    expect(second.status).toBe(503);
    expect(second.headers["retry-after"]).toBe("5");

    release();
    expect((await first).status).toBe(200);
    store.beforePage = null;
    expect((await request(server).get(`/api/matches/${MATCH_ID}/balls?since=2400`)).status).toBe(200); // the slot was freed
  });

  it("sheds with 503 when the pool is exhausted before the response starts", async () => {
    store.beforePage = () => {
      throw poolTimeout();
    };
    const res = await request(app()).get(`/api/matches/${MATCH_ID}/balls`);
    expect(res.status).toBe(503);
  });
});

describe("POST /api/matches/:id/simulate", () => {
  const delivery = HISTORY[40]!;

  it("returns 401 without a token, before any lookup", async () => {
    const commands = fakeCommands(delivery);
    const res = await request(app({ commands })).post(`/api/matches/${MATCH_ID}/simulate`);
    expect(res.status).toBe(401);
    expect(commands.requestDelivery).not.toHaveBeenCalled();
  });

  it("returns 401 for an invalid token", async () => {
    const res = await request(app({ commands: fakeCommands(delivery) }))
      .post(`/api/matches/${MATCH_ID}/simulate`)
      .set("Authorization", "Bearer not-a-jwt");
    expect(res.status).toBe(401);
  });

  it("returns 403 to a FAN and runs nothing", async () => {
    const commands = fakeCommands(delivery);
    const res = await request(app({ commands })).post(`/api/matches/${MATCH_ID}/simulate`).set("Authorization", tokenFor("FAN"));
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("FORBIDDEN");
    expect(commands.requestDelivery).not.toHaveBeenCalled();
  });

  it("returns 403 to a FAN even for an unknown match (authorization before lookup)", async () => {
    const res = await request(app({ commands: fakeCommands(delivery) }))
      .post("/api/matches/no-such-match/simulate")
      .set("Authorization", tokenFor("FAN"));
    expect(res.status).toBe(403);
  });

  it("lets an ADMIN bowl the next ball: 200 with the persisted ball event", async () => {
    const commands = fakeCommands(delivery);
    const res = await request(app({ commands })).post(`/api/matches/${MATCH_ID}/simulate`).set("Authorization", tokenFor("ADMIN"));
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ball: toBallEvent(delivery) });
    expect(res.body.ball).toMatchObject({ type: "ball", seq: delivery.seq });
    expect(commands.requestDelivery).toHaveBeenCalledWith({ matchId: MATCH_ID });
  });

  it("returns 404 to an ADMIN for an unknown match, running nothing", async () => {
    const commands = fakeCommands(delivery);
    const res = await request(app({ commands })).post("/api/matches/no-such-match/simulate").set("Authorization", tokenFor("ADMIN"));
    expect(res.status).toBe(404);
    expect(commands.requestDelivery).not.toHaveBeenCalled();
  });

  it("returns 409 for an existing match the simulator does not drive", async () => {
    const commands = fakeCommands(delivery);
    const res = await request(app({ commands })).post("/api/matches/other-match/simulate").set("Authorization", tokenFor("ADMIN"));
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("MATCH_NOT_SIMULATED");
    expect(commands.requestDelivery).not.toHaveBeenCalled();
  });

  it("returns 503 when this process runs no simulator", async () => {
    const res = await request(app({ commands: null })).post(`/api/matches/${MATCH_ID}/simulate`).set("Authorization", tokenFor("ADMIN"));
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe("SIMULATOR_UNAVAILABLE");
  });

  it.each<SimulatorCommandCode>(["NOT_LEADER", "BUSY", "TIMEOUT", "DELIVERY_FAILED"])(
    "returns 503 with Retry-After when the simulator reports %s",
    async (code) => {
      const res = await request(app({ commands: fakeCommands(code) }))
        .post(`/api/matches/${MATCH_ID}/simulate`)
        .set("Authorization", tokenFor("ADMIN"));
      expect(res.status).toBe(503);
      expect(res.headers["retry-after"]).toBe("5");
      expect(res.body.error.code).toBe("SIMULATOR_UNAVAILABLE");
    },
  );

  it("returns 503 on a non-leader instance: the real orchestrator that is not running refuses", async () => {
    const orchestrator = createSimulatorOrchestrator({ repository: new MemorySimulatorStore(), random: createSeededRandom(1), log: () => {} });
    const res = await request(app({ commands: orchestrator })).post(`/api/matches/${MATCH_ID}/simulate`).set("Authorization", tokenFor("ADMIN"));
    expect(res.status).toBe(503);
    expect(res.body.error.message).toMatch(/not the simulator leader/);
  });

  it("serializes concurrent manual requests with the scheduled loop (real orchestrator, real timers)", async () => {
    const memory = new MemorySimulatorStore();
    let active = 0;
    let maxActive = 0;
    memory.beforePersist = async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
    };
    const orchestrator = createSimulatorOrchestrator({
      repository: memory,
      random: createSeededRandom(3),
      timing: { tickIntervalMs: 15 },
      log: () => {},
    });
    const controller = new AbortController();
    const running = orchestrator.run(controller.signal);
    await vi.waitFor(() => expect(orchestrator.status).toBe("running"));

    const server = app({ commands: orchestrator });
    const auth = tokenFor("ADMIN");
    const responses = await Promise.all(
      Array.from({ length: 6 }, () => request(server).post(`/api/matches/${MATCH_ID}/simulate`).set("Authorization", auth)),
    );
    controller.abort();
    await running;

    expect(responses.map((r) => r.status)).toEqual([200, 200, 200, 200, 200, 200]);
    const manualSeqs = responses.map((r) => r.body.ball.seq as number);
    expect(new Set(manualSeqs).size).toBe(6); // each request got its own ball
    expect(maxActive).toBe(1); // never two persists at once, manual or scheduled
    expect(memory.balls.map((b) => b.seq)).toEqual(memory.balls.map((_, i) => i + 1)); // gap-free history
    for (const response of responses) {
      expect(memory.balls.find((b) => b.seq === response.body.ball.seq)).toBeDefined(); // the returned ball was persisted
    }
  });
});

describe("player names in REST ball events", () => {
  function directory(fail = false) {
    const lookups: number[] = [];
    const players = createPlayerDirectory(
      {
        player: {
          findMany: async ({ where }) => {
            lookups.push(where.id.in.length);
            if (fail) throw new Error("down");
            return where.id.in.map((id) => ({ id, name: `Name of ${id}` }));
          },
        },
      },
      { log: () => {} },
    );
    return { players, lookups };
  }

  it("names striker, non-striker, bowler and the dismissed player in the ball history, with one lookup per page at most", async () => {
    const { players, lookups } = directory();
    const res = await request(app({ players })).get(`/api/matches/${MATCH_ID}/balls`);
    expect(res.status).toBe(200);
    expect(res.body.balls).toHaveLength(2_500);
    expect(lookups.length).toBeLessThanOrEqual(3); // three pages, and later pages only ask for new ids
    for (const ball of res.body.balls) {
      expect(ball.strikerName).toBe(`Name of ${ball.strikerId}`);
      expect(ball.nonStrikerName).toBe(`Name of ${ball.nonStrikerId}`);
      expect(ball.bowlerName).toBe(`Name of ${ball.bowlerId}`);
      expect(ball.playerOutName).toBe(ball.playerOutId === null ? null : `Name of ${ball.playerOutId}`);
    }
    const wicket = res.body.balls.find((b: { playerOutId: string | null }) => b.playerOutId !== null);
    expect(wicket.playerOutName).toBe(`Name of ${wicket.playerOutId}`);
    expect(res.body.balls[0]).toEqual({ ...toBallEvent(HISTORY[0]!, players), commentary: null });
  });

  it("still returns the whole history, with null names, when names cannot be loaded", async () => {
    const { players } = directory(true);
    const res = await request(app({ players })).get(`/api/matches/${MATCH_ID}/balls?since=2490`);
    expect(res.status).toBe(200);
    expect(res.body.balls.map((b: { seq: number }) => b.seq)).toEqual([2491, 2492, 2493, 2494, 2495, 2496, 2497, 2498, 2499, 2500]);
    expect(res.body.balls.every((b: { strikerName: unknown }) => b.strikerName === null)).toBe(true);
  });

  it("names the players of the ball returned by POST /simulate", async () => {
    const { players } = directory();
    const delivery = HISTORY.find((d) => d.playerOutId !== null)!;
    const res = await request(app({ players, commands: fakeCommands(delivery) }))
      .post(`/api/matches/${MATCH_ID}/simulate`)
      .set("Authorization", tokenFor("ADMIN"));
    expect(res.status).toBe(200);
    expect(res.body.ball).toMatchObject({
      strikerName: `Name of ${delivery.strikerId}`,
      bowlerName: `Name of ${delivery.bowlerId}`,
      playerOutName: `Name of ${delivery.playerOutId}`,
    });
  });
});

describe("commentary in the REST ball history", () => {
  it("each ball carries its commentary line or null, read once per page", async () => {
    store.balls = HISTORY.slice(0, 1_200);
    const ranges: [number, number][] = [];
    const commentary = {
      loadCommentaryRange: vi.fn(async (_matchId: string, from: number, to: number) => {
        ranges.push([from, to]);
        return new Map([
          [2, "Driven for four."],
          [1_100, "Edged behind!"],
        ]);
      }),
    };
    const res = await request(app({ commentary })).get(`/api/matches/${MATCH_ID}/balls`);
    expect(res.status).toBe(200);
    expect(res.body.balls[0].commentary).toBeNull();
    expect(res.body.balls[1].commentary).toBe("Driven for four.");
    expect(res.body.balls[1_099].commentary).toBe("Edged behind!");
    expect(ranges).toEqual([
      [1, MAX_DELIVERY_PAGE_SIZE],
      [MAX_DELIVERY_PAGE_SIZE + 1, 1_200],
    ]);
  });

  it("a failed commentary read leaves every line null instead of failing the history", async () => {
    store.balls = HISTORY.slice(0, 5);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const commentary = { loadCommentaryRange: vi.fn(async () => Promise.reject(new Error("db down"))) };
    const res = await request(app({ commentary })).get(`/api/matches/${MATCH_ID}/balls`);
    expect(res.status).toBe(200);
    expect(res.body.balls.map((b: { commentary: unknown }) => b.commentary)).toEqual([null, null, null, null, null]);
    errors.mockRestore();
  });
});
