/**
 * Ask the Match (fake AI client only): the stats service supplies the facts,
 * the LLM only phrases, questions the data can't answer are refused, and an
 * answer can never contain a number that is not in the facts.
 */
import { randomUUID } from "node:crypto";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";

const findUnique = vi.hoisted(() => vi.fn());
vi.mock("../../src/lib/prisma.js", () => ({ prisma: { user: { findUnique } } }));

import { createApp } from "../../src/app.js";
import { signAccessToken } from "../../src/lib/jwt.js";
import { createFakeAiClient, failingHandler, type FakeAiHandler } from "../../src/modules/ai/ai.fake.js";
import { createAskService, inventedNumbers, numbersIn, REFUSAL_TEXT } from "../../src/modules/ask/ask.service.js";
import { ChatRateLimiter } from "../../src/modules/chat/chat.rate-limit.js";
import { computeMatchFacts, type Fact, type MatchFacts, type StatsInput } from "../../src/modules/ask/match.stats.js";
import type { MatchFactsSource } from "../../src/modules/ask/match.stats.repository.js";
import { DEMO_INNINGS_CONFIG } from "../../src/modules/simulator/simulator.config.js";
import { createSeededRandom } from "../../src/modules/simulator/simulator.random.js";
import { simulateMatch } from "../support/simulated-match.js";

const MATCH = {
  id: "demo",
  name: "Krikbuzz Live Demo Match",
  status: "LIVE",
  venue: "Krikbuzz Oval",
  format: "T20",
  team1: { id: "team1", name: "Highland Hawks" },
  team2: { id: "team2", name: "Coastal Comets" },
};

/** Facts for a demo match `count` deliveries in (seeded, so stable). */
function factsAfter(count: number, seed = 5): { facts: MatchFacts; input: StatsInput } {
  const match = simulateMatch({ matchId: "demo", seed, deliveries: count });
  const input: StatsInput = {
    match: MATCH,
    state: match.current,
    config: DEMO_INNINGS_CONFIG,
    balls: match.deliveries.filter((d) => d.loopNo === match.current.loopNo),
    nameOf: (id) => `Player ${id}`,
    latestResult: null,
  };
  return { facts: computeMatchFacts(input), input };
}

const value = (facts: MatchFacts, key: string) => facts.facts.find((f) => f.key === key)?.value;

describe("stats service (computeMatchFacts)", () => {
  it("matches the persisted state and is internally consistent", () => {
    const { facts, input } = factsAfter(90);
    const state = input.state!;
    expect(value(facts, "current.innings")).toBe(state.innings);
    const p = `inn${state.innings}`;
    expect(value(facts, `${p}.runs`)).toBe(state.runs);
    expect(value(facts, `${p}.wickets`)).toBe(state.wickets);
    expect(value(facts, `${p}.overs`)).toBe(`${Math.floor(state.legalBalls / 6)}.${state.legalBalls % 6}`);
    expect(facts.asOfSeq).toBe(state.lastSeq);

    // Batters' runs plus extras make the innings total; bowlers' and run-out wickets make the wickets.
    for (const innings of [1, 2]) {
      const q = `inn${innings}`;
      const runs = value(facts, `${q}.runs`);
      if (runs === undefined) continue;
      const batterRuns = facts.facts.filter((f) => f.key.startsWith(`${q}.batter.`) && f.key.endsWith(".runs")).reduce((n, f) => n + (f.value as number), 0);
      expect(batterRuns + (value(facts, `${q}.extras`) as number)).toBe(runs);
      const balls = input.balls.filter((b) => b.innings === innings);
      const runOuts = balls.filter((b) => b.wicketType === "runOut").length;
      const bowlerWickets = facts.facts.filter((f) => f.key.startsWith(`${q}.bowler.`) && f.key.endsWith(".wickets")).reduce((n, f) => n + (f.value as number), 0);
      expect(bowlerWickets + runOuts).toBe(value(facts, `${q}.wickets`));
    }
  });

  it("gives the chase facts in the second innings", () => {
    const { facts, input } = factsAfter(170);
    const state = input.state!;
    expect(state.innings).toBe(2);
    expect(value(facts, "current.target")).toBe(state.target);
    expect(value(facts, "current.runsNeeded")).toBe(Math.max(0, state.target! - state.runs));
    expect(value(facts, "current.ballsRemaining")).toBe(DEMO_INNINGS_CONFIG.maxLegalBalls - state.legalBalls);
    expect(value(facts, "inn1.status")).toBe("completed");
  });

  it("a match without live data has no asOfSeq and no scoring facts", () => {
    const facts = computeMatchFacts({ match: { ...MATCH, status: "UPCOMING" }, state: null, config: null, balls: [], nameOf: () => null, latestResult: null });
    expect(facts.asOfSeq).toBeNull();
    expect(facts.facts.every((f) => f.key.startsWith("match."))).toBe(true);
  });
});

describe("number verification", () => {
  it("finds digits and number words, but not 'a four' or 'no one'", () => {
    expect(numbersIn("85/3 after 12.3 overs, RR 6.89")).toEqual([85, 3, 12.3, 6.89]);
    expect(numbersIn("He hit twelve runs and twice found the rope")).toEqual([12, 2]);
    expect(numbersIn("He hit a four, then another six; no one else scored")).toEqual([]);
    expect(numbersIn("four fours")).toEqual([4]);
  });

  it("reports numbers that are in no fact and not in the question", () => {
    const facts: Fact[] = [
      { key: "inn1.score", label: "Score", value: "85/3" },
      { key: "inn1.runRate", label: "Run rate", value: 6.89 },
    ];
    expect(inventedNumbers("They are 85/3 at 6.89 an over.", facts, "What's the score?")).toEqual([]);
    expect(inventedNumbers("They are 85/3 and will make 170.", facts, "Score?")).toEqual([170]);
    expect(inventedNumbers("They are 85/3 at about 7 an over.", facts, "Score?")).toEqual([7]);
    expect(inventedNumbers("Nobody has reached 50 yet.", facts, "Has anyone scored 50?")).toEqual([]);
    expect(inventedNumbers("They need ninety more.", facts, "How many more?")).toEqual([90]);
  });
});

describe("ask service", () => {
  const { facts } = factsAfter(90);
  const runsKey = `inn${value(facts, "current.innings")}.runs`;
  const runs = value(facts, runsKey) as number;

  function serviceAnswering(output: unknown) {
    const ai = createFakeAiClient({ ask: () => output });
    return { ai, service: createAskService(ai, { log: () => {} }) };
  }

  it("answers from the facts and returns the facts it used", async () => {
    const { ai, service } = serviceAnswering({ answerable: true, answer: `They have ${runs} runs.`, usedFacts: [runsKey] });
    const result = await service.ask(facts, "How many runs do they have?");
    expect(result).toEqual({ answered: true, answer: `They have ${runs} runs.`, facts: [facts.facts.find((f) => f.key === runsKey)], asOfSeq: facts.asOfSeq });
    const call = ai.callsFor("ask")[0]!;
    // The facts and the question, as data, are all the LLM gets.
    expect(call.prompt).toContain(`${runsKey} | `);
    expect(call.prompt).toContain("<question>\nHow many runs do they have?\n</question>");
  });

  it("refuses a question the data can't answer", async () => {
    const { service } = serviceAnswering({ answerable: false, answer: "", usedFacts: [] });
    expect(await service.ask(facts, "Who will win the next World Cup?")).toEqual({
      answered: false,
      reason: "UNANSWERABLE",
      answer: REFUSAL_TEXT.UNANSWERABLE,
      asOfSeq: facts.asOfSeq,
    });
  });

  it("never returns an answer with an invented number, whatever the model says", async () => {
    for (const answer of [`They have ${runs + 1000} runs.`, "They'll reach 999 for sure.", "They need ninety-nine more."]) {
      const { service } = serviceAnswering({ answerable: true, answer, usedFacts: [runsKey] });
      const result = await service.ask(facts, "How are they doing?");
      expect(result).toMatchObject({ answered: false, reason: "UNVERIFIED", answer: REFUSAL_TEXT.UNVERIFIED });
    }
  });

  it("refuses an answer citing a fact that does not exist", async () => {
    const { service } = serviceAnswering({ answerable: true, answer: `They have ${runs} runs.`, usedFacts: ["inn9.runs"] });
    expect(await service.ask(facts, "Runs?")).toMatchObject({ answered: false, reason: "UNVERIFIED" });
  });

  it("property: over many random model answers, every number of every returned answer is a fact value or in the question", async () => {
    const random = createSeededRandom(99);
    const numericFacts = facts.facts.filter((f) => typeof f.value === "number");
    let answered = 0;
    for (let i = 0; i < 300; i += 1) {
      const fact = numericFacts[Math.floor(random() * numericFacts.length)]!;
      const extra = random() < 0.5 ? ` and maybe ${Math.floor(random() * 500)}` : "";
      const handler: FakeAiHandler = () => ({ answerable: true, answer: `${fact.label}: ${fact.value}${extra}.`, usedFacts: [fact.key] });
      const service = createAskService(createFakeAiClient({ ask: handler }), { log: () => {} });
      const result = await service.ask(facts, "Tell me something");
      if (!result.answered) continue;
      answered += 1;
      expect(inventedNumbers(result.answer, facts.facts, "Tell me something")).toEqual([]);
    }
    expect(answered).toBeGreaterThan(50); // the check is exercised, not vacuous
  });

  it("refuses without calling the AI when the match has no live data", async () => {
    const { ai, service } = serviceAnswering({ answerable: true, answer: "x", usedFacts: [] });
    const result = await service.ask({ matchId: "demo", asOfSeq: null, facts: [] }, "Score?");
    expect(result).toMatchObject({ answered: false, reason: "NO_DATA" });
    expect(ai.calls).toHaveLength(0);
  });
});

describe("POST /api/matches/:id/ask", () => {
  const { facts } = factsAfter(60);
  const source: MatchFactsSource = { loadMatchFacts: async (id) => (id === "demo" ? facts : null) };
  const runsKey = `inn${value(facts, "current.innings")}.runs`;
  const runs = value(facts, runsKey) as number;

  function tokenFor(): string {
    const id = randomUUID();
    findUnique.mockImplementation(async (args: { where: { id: string } }) => (args.where.id === id ? { id, name: "Asha", email: "a@example.com", role: "FAN" } : null));
    return `Bearer ${signAccessToken(id)}`;
  }

  function appWith(handler: FakeAiHandler | null, limiter?: ChatRateLimiter) {
    const ai = handler === null ? null : createFakeAiClient({ ask: handler });
    return createApp({ ai, ask: { facts: source, service: ai === null ? null : createAskService(ai, { log: () => {} }), rateLimiter: limiter } });
  }

  const ask = (app: ReturnType<typeof createApp>, question: unknown, token?: string, matchId = "demo") => {
    const req = request(app).post(`/api/matches/${matchId}/ask`);
    if (token) req.set("Authorization", token);
    return req.send({ question });
  };

  beforeEach(() => {
    findUnique.mockReset();
  });

  it("200 with the answer and its facts", async () => {
    const res = await ask(appWith(() => ({ answerable: true, answer: `${runs} runs so far.`, usedFacts: [runsKey] })), "How many runs?", tokenFor());
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ answered: true, answer: `${runs} runs so far.`, asOfSeq: facts.asOfSeq });
    expect(res.body.facts).toEqual([facts.facts.find((f) => f.key === runsKey)]);
  });

  it("200 with a refusal for an unanswerable question", async () => {
    const res = await ask(appWith(() => ({ answerable: false, answer: "", usedFacts: [] })), "What's the weather?", tokenFor());
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ answered: false, reason: "UNANSWERABLE" });
  });

  it("requires authentication and a valid question", async () => {
    const app = appWith(() => ({ answerable: false, answer: "", usedFacts: [] }));
    expect((await ask(app, "How many runs?")).status).toBe(401);
    expect((await ask(app, "hi", tokenFor())).status).toBe(400);
    expect((await ask(app, "x".repeat(301), tokenFor())).status).toBe(400);
    expect((await ask(app, 42, tokenFor())).status).toBe(400);
  });

  it("404 for an unknown match", async () => {
    const res = await ask(appWith(() => ({ answerable: false, answer: "", usedFacts: [] })), "How many runs?", tokenFor(), "nope");
    expect(res.status).toBe(404);
  });

  it("503 AI_UNAVAILABLE without an AI, or when it fails", async () => {
    expect((await ask(appWith(null), "How many runs?", tokenFor())).body.error.code).toBe("AI_UNAVAILABLE");
    const res = await ask(appWith(failingHandler("TIMEOUT")), "How many runs?", tokenFor());
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe("AI_UNAVAILABLE");
  });

  it("is rate limited per user (429 with Retry-After)", async () => {
    const app = appWith(() => ({ answerable: false, answer: "", usedFacts: [] }), new ChatRateLimiter([{ max: 2, windowMs: 60_000 }]));
    const token = tokenFor();
    expect((await ask(app, "How many runs?", token)).status).toBe(200);
    expect((await ask(app, "How many runs?", token)).status).toBe(200);
    const res = await ask(app, "How many runs?", token);
    expect(res.status).toBe(429);
    expect(res.headers["retry-after"]).toBeDefined();
  });
});
