import { randomUUID } from "node:crypto";
import pg from "pg";
import request from "supertest";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../../src/app.js";
import { createMatchStatsRepository } from "../../src/modules/ask/match.stats.repository.js";
import { COMMENTARY_NOTIFICATION_CHANNEL, createCommentaryRepository } from "../../src/modules/commentary/commentary.repository.js";
import { createSimulatorRepository } from "../../src/modules/simulator/simulator.repository.js";
import { prisma, resetDatabase } from "../support/db.js";
import { directTestUrl } from "../support/direct-test-url.js";
import { simulateMatch } from "../support/simulated-match.js";

/**
 * AI features against the dedicated TEST database (guarded): commentary
 * storage and its transactional NOTIFY, commentary in the ball history API,
 * and the stats service's reads. No AI provider is involved.
 */
vi.setConfig({ testTimeout: 60_000 });

const WAIT_MS = 15_000;
const simulator = createSimulatorRepository(prisma);
const commentary = createCommentaryRepository(prisma);

let listener: pg.Client;
const received: string[] = [];
const waiters = new Set<{ match: (payload: string) => boolean; resolve: () => void }>();

function waitFor(match: (payload: string) => boolean, what: string): Promise<void> {
  if (received.some(match)) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const waiter = {
      match,
      resolve: () => {
        clearTimeout(timer);
        waiters.delete(waiter);
        resolve();
      },
    };
    const timer = setTimeout(() => {
      waiters.delete(waiter);
      reject(new Error(`no notification for ${what} within ${WAIT_MS} ms`));
    }, WAIT_MS);
    waiters.add(waiter);
  });
}

/** Commits a marker on the commentary channel and waits for it: everything committed before has arrived. */
async function sync(): Promise<void> {
  const marker = `marker:${randomUUID()}`;
  await prisma.$queryRaw`SELECT 1 AS notified FROM pg_notify('krikbuzz_commentary', ${marker})`;
  await waitFor((payload) => payload === marker, "the marker");
}

const lines = () => received.filter((payload) => !payload.startsWith("marker:")).map((payload) => JSON.parse(payload));

/** A match with `count` persisted balls, through the real repository. */
async function persistedMatch(matchId: string, count: number) {
  const m = simulateMatch({ matchId, seed: 13, deliveries: count });
  await simulator.createMatchWithState({ matchId, name: "AI test match" });
  for (let i = 0; i < count; i += 1) {
    await simulator.persistDelivery({ matchId, expectedLastSeq: i, delivery: m.deliveries[i]!, nextState: m.before[i + 1] ?? m.current });
  }
  return m;
}

beforeAll(async () => {
  listener = new pg.Client({ connectionString: directTestUrl(), application_name: "krikbuzz-ai-test-listener" });
  listener.on("error", () => {});
  listener.on("notification", (msg) => {
    const payload = msg.payload ?? "";
    received.push(payload);
    for (const waiter of [...waiters]) if (waiter.match(payload)) waiter.resolve();
  });
  await listener.connect();
  await listener.query(`LISTEN ${COMMENTARY_NOTIFICATION_CHANNEL}`);
});

beforeEach(async () => {
  await resetDatabase();
  await sync();
  received.length = 0;
});

afterEach(() => {
  waiters.clear();
});

afterAll(async () => {
  await listener.query(`UNLISTEN ${COMMENTARY_NOTIFICATION_CHANNEL}`).catch(() => {});
  await listener.end();
  await resetDatabase();
  await prisma.$disconnect();
});

describe("commentary storage", () => {
  it("saves one line per ball and notifies it once, on commit", async () => {
    await persistedMatch("ai-a", 3);
    expect(await commentary.saveCommentary({ matchId: "ai-a", ballSeq: 2, text: "Pulled away for four!" })).toBe("saved");
    await waitFor((payload) => payload.includes('"ballSeq":2'), "ball 2's line");
    // A second line for the same ball is ignored and notifies nobody.
    expect(await commentary.saveCommentary({ matchId: "ai-a", ballSeq: 2, text: "Another take" })).toBe("exists");
    await sync();
    expect(lines()).toEqual([{ matchId: "ai-a", ballSeq: 2, text: "Pulled away for four!" }]);

    const stored = await prisma.commentary.findMany({ where: { matchId: "ai-a" } });
    expect(stored.map((c) => [c.ballSeq, c.text])).toEqual([[2, "Pulled away for four!"]]);
    expect(await commentary.loadCommentaryRange("ai-a", 1, 3)).toEqual(new Map([[2, "Pulled away for four!"]]));
  });

  it("refuses a line for a ball that does not exist (foreign key) and notifies nothing", async () => {
    await persistedMatch("ai-b", 1);
    await expect(commentary.saveCommentary({ matchId: "ai-b", ballSeq: 99, text: "Ghost ball" })).rejects.toThrow();
    await sync();
    expect(lines()).toEqual([]);
  });

  it("GET /api/matches/:id/balls carries each ball's commentary", async () => {
    await persistedMatch("ai-c", 3);
    await commentary.saveCommentary({ matchId: "ai-c", ballSeq: 3, text: "Clean bowled!" });
    const res = await request(createApp({ ai: null })).get("/api/matches/ai-c/balls");
    expect(res.status).toBe(200);
    expect(res.body.balls.map((b: { seq: number; commentary: string | null }) => [b.seq, b.commentary])).toEqual([
      [1, null],
      [2, null],
      [3, "Clean bowled!"],
    ]);
  });
});

describe("stats service reads", () => {
  it("loads facts that agree with the persisted state", async () => {
    const m = await persistedMatch("ai-d", 20);
    const facts = await createMatchStatsRepository(prisma).loadMatchFacts("ai-d");
    expect(facts).not.toBeNull();
    const value = (key: string) => facts!.facts.find((f) => f.key === key)?.value;
    expect(facts!.asOfSeq).toBe(20);
    expect(value("match.name")).toBe("AI test match");
    expect(value("inn1.runs")).toBe(m.current.runs);
    expect(value("inn1.wickets")).toBe(m.current.wickets);
    expect(value("inn1.legalBalls")).toBe(m.current.legalBalls);
  });

  it("is null for an unknown match", async () => {
    expect(await createMatchStatsRepository(prisma).loadMatchFacts("nope")).toBeNull();
  });
});
