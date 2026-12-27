/**
 * AI ball commentary (fake AI client only): a queued background job writes
 * one line per ball after the ball was persisted, and can never delay or
 * fail the score update.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeAiClient, failingHandler, hangingHandler } from "../../src/modules/ai/ai.fake.js";
import { buildCommentaryRequest, cleanCommentaryLine, COMMENTARY_MAX_CHARS, describeDelivery } from "../../src/modules/commentary/commentary.prompt.js";
import { createCommentaryQueue } from "../../src/modules/commentary/commentary.queue.js";
import type { CommentaryView } from "../../src/modules/commentary/commentary.repository.js";
import { toCommentaryEvent } from "../../src/modules/realtime/realtime.messages.js";
import { parseCommentaryNotification } from "../../src/modules/realtime/realtime.listener.js";
import type { Delivery } from "../../src/modules/scoring/scoring.types.js";
import { DEMO_MATCH_ID } from "../../src/modules/simulator/simulator.config.js";
import { createSimulatorOrchestrator } from "../../src/modules/simulator/simulator.orchestrator.js";
import { createSeededRandom } from "../../src/modules/simulator/simulator.random.js";
import type { PlayerDirectory } from "../../src/modules/teams/players.directory.js";
import { MemorySimulatorStore } from "../support/memory-simulator-store.js";
import { simulateMatch } from "../support/simulated-match.js";

const TICK = 2_500;
const DELIVERIES = simulateMatch({ matchId: DEMO_MATCH_ID, seed: 7, deliveries: 40 }).deliveries;

const names: PlayerDirectory = {
  nameOf: (id) => `Player ${id.slice(-2)}`,
  ensure: async () => {},
};

class MemoryCommentaryStore {
  readonly lines: CommentaryView[] = [];
  async saveCommentary(line: CommentaryView): Promise<"saved" | "exists"> {
    if (this.lines.some((l) => l.matchId === line.matchId && l.ballSeq === line.ballSeq)) return "exists";
    this.lines.push(line);
    return "saved";
  }
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("commentary prompt", () => {
  it("states only the delivery's facts and asks for low effort, structured output", () => {
    const wicket = DELIVERIES.find((d) => d.wicketType !== null)!;
    const request = buildCommentaryRequest(wicket, names);
    expect(request.task).toBe("commentary");
    expect(request.effort).toBe("low");
    expect(request.prompt.split("\n")[0]).toBe(`Delivery: ${describeDelivery(wicket, names)}`);
    expect(request.prompt).toContain(`${wicket.runsAfter}/${wicket.wicketsAfter}`);
    expect(request.prompt).toContain("WICKET");
    expect(request.system).toMatch(/Never invent a number/);
  });

  it("cleans a line to one bounded line", () => {
    expect(cleanCommentaryLine('  "Smashed\nover   long-on!"  ')).toBe("Smashed over long-on!");
    expect(cleanCommentaryLine(" \n ")).toBeNull();
    const long = cleanCommentaryLine("x".repeat(COMMENTARY_MAX_CHARS + 50))!;
    expect([...long]).toHaveLength(COMMENTARY_MAX_CHARS);
    expect(long.endsWith("…")).toBe(true);
  });
});

describe("commentary events", () => {
  it("validates the WebSocket event and the notification payload", () => {
    expect(toCommentaryEvent({ matchId: "demo", ballSeq: 3, text: "Edged and taken!" })).toEqual({
      type: "commentary",
      matchId: "demo",
      ballSeq: 3,
      text: "Edged and taken!",
    });
    expect(() => toCommentaryEvent({ matchId: "demo", ballSeq: 0, text: "x" })).toThrow();
    expect(parseCommentaryNotification('{"matchId":"demo","ballSeq":3,"text":"Edged"}')).toEqual({
      ok: true,
      line: { matchId: "demo", ballSeq: 3, text: "Edged" },
    });
    expect(parseCommentaryNotification('{"matchId":"demo","ballSeq":3,"text":"Edged","extra":1}').ok).toBe(false);
    expect(parseCommentaryNotification("nope").ok).toBe(false);
  });
});

describe("commentary queue", () => {
  it("enqueue returns at once and never calls the AI on the caller's turn", async () => {
    const ai = createFakeAiClient({ commentary: () => ({ line: "Crashed through the covers!" }) });
    const store = new MemoryCommentaryStore();
    const queue = createCommentaryQueue({ ai, store, players: names, log: () => {} });
    queue.enqueue(DELIVERIES[0]!);
    expect(ai.calls).toHaveLength(0); // nothing ran synchronously
    await queue.idle();
    expect(store.lines).toEqual([{ matchId: DEMO_MATCH_ID, ballSeq: 1, text: "Crashed through the covers!" }]);
  });

  it("a failing or hanging AI is logged, never thrown, and later balls still get commentary", async () => {
    const ai = createFakeAiClient({ commentary: failingHandler("UNAVAILABLE") });
    const store = new MemoryCommentaryStore();
    const logs: string[] = [];
    const queue = createCommentaryQueue({ ai, store, players: names, deadlineMs: 1_000, log: (m) => logs.push(m) });
    expect(() => queue.enqueue(DELIVERIES[0]!)).not.toThrow();
    await queue.idle();
    ai.setHandler("commentary", hangingHandler);
    queue.enqueue(DELIVERIES[1]!);
    await vi.advanceTimersByTimeAsync(1_000); // the job's deadline
    await queue.idle();
    ai.setHandler("commentary", () => ({ line: "Back on track." }));
    queue.enqueue(DELIVERIES[2]!);
    await queue.idle();
    expect(store.lines.map((l) => l.ballSeq)).toEqual([3]);
    expect(queue.stats()).toMatchObject({ saved: 1, failed: 2 });
    expect(logs.some((m) => m.includes("UNAVAILABLE"))).toBe(true);
    expect(logs.some((m) => m.includes("TIMEOUT"))).toBe(true);
  });

  it("is bounded: when full, the oldest waiting ball is dropped", async () => {
    const ai = createFakeAiClient({ commentary: hangingHandler });
    const queue = createCommentaryQueue({ ai, store: new MemoryCommentaryStore(), players: names, concurrency: 1, maxPending: 3, log: () => {} });
    for (const delivery of DELIVERIES.slice(0, 6)) queue.enqueue(delivery);
    await vi.advanceTimersByTimeAsync(0);
    // All six arrived before the first job started: 1-3 were dropped, 4 runs, 5 and 6 wait.
    expect(queue.stats()).toMatchObject({ running: 1, pending: 2, dropped: 3 });
    expect(ai.calls.map((c) => c.prompt.split("\n")[0])).toEqual([`Delivery: ${describeDelivery(DELIVERIES[3]!, names)}`]);
    await queue.stop();
  });

  it("an empty line is not stored", async () => {
    const store = new MemoryCommentaryStore();
    const queue = createCommentaryQueue({ ai: createFakeAiClient({ commentary: () => ({ line: "   " }) }), store, players: names, log: () => {} });
    queue.enqueue(DELIVERIES[0]!);
    await queue.idle();
    expect(store.lines).toHaveLength(0);
  });
});

describe("commentary never blocks the score update", () => {
  function start(onDeliveryPersisted: (delivery: Delivery) => void) {
    const store = new MemorySimulatorStore();
    const order: string[] = [];
    store.afterPersist = (params) => {
      order.push(`persisted ${params.delivery.seq}`);
    };
    const orchestrator = createSimulatorOrchestrator({
      repository: store,
      random: createSeededRandom(11),
      log: () => {},
      onDeliveryPersisted: (delivery) => {
        order.push(`commentary queued ${delivery.seq}`);
        onDeliveryPersisted(delivery);
      },
    });
    const controller = new AbortController();
    const done = orchestrator.run(controller.signal);
    return {
      store,
      order,
      orchestrator,
      async stop() {
        controller.abort();
        await vi.runOnlyPendingTimersAsync();
        await done;
      },
    };
  }

  it("balls keep their 2.5 s cadence while every AI call hangs", async () => {
    const ai = createFakeAiClient({ commentary: hangingHandler });
    const commentary = new MemoryCommentaryStore();
    const queue = createCommentaryQueue({ ai, store: commentary, players: names, log: () => {} });
    const run = start((delivery) => queue.enqueue(delivery));
    await vi.advanceTimersByTimeAsync(0);

    for (let tick = 1; tick <= 10; tick += 1) {
      await vi.advanceTimersByTimeAsync(TICK);
      // Exactly one more ball per tick, on time, although no AI call has ever answered.
      expect(run.store.balls.map((b) => b.seq)).toEqual(Array.from({ length: tick }, (_, i) => i + 1));
    }
    expect(ai.callsFor("commentary").length).toBeGreaterThan(0);
    expect(commentary.lines).toHaveLength(0);
    await queue.stop();
    await run.stop();
  });

  it("commentary is queued only after the ball's transaction committed", async () => {
    const queued: number[] = [];
    const run = start((delivery) => queued.push(delivery.seq));
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(TICK * 3);
    expect(run.order).toEqual(["persisted 1", "commentary queued 1", "persisted 2", "commentary queued 2", "persisted 3", "commentary queued 3"]);
    await run.stop();
  });

  it("no commentary is queued for a delivery that failed to persist", async () => {
    const queued: number[] = [];
    const run = start((delivery) => queued.push(delivery.seq));
    await vi.advanceTimersByTimeAsync(0);
    run.store.beforePersist = () => {
      throw new Error("connection reset");
    };
    await vi.advanceTimersByTimeAsync(TICK);
    expect(queued).toEqual([]);
    await run.stop();
  });

  it("a throwing commentary hook is ignored: the simulation continues", async () => {
    const run = start(() => {
      throw new Error("commentary exploded");
    });
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(TICK * 4);
    expect(run.store.balls.map((b) => b.seq)).toEqual([1, 2, 3, 4]);
    expect(run.orchestrator.status).toBe("running");
    await run.stop();
  });

  it("with a working AI, each ball gets its line after the ball", async () => {
    const ai = createFakeAiClient({ commentary: () => new Promise((resolve) => setTimeout(() => resolve({ line: "Lovely shot." }), 4_000)) });
    const commentary = new MemoryCommentaryStore();
    const queue = createCommentaryQueue({ ai, store: commentary, players: names, concurrency: 4, log: () => {} });
    const run = start((delivery) => queue.enqueue(delivery));
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(TICK);
    expect(run.store.balls).toHaveLength(1);
    expect(commentary.lines).toHaveLength(0); // the ball is live; its line is still being written
    await vi.advanceTimersByTimeAsync(TICK * 3);
    expect(run.store.balls).toHaveLength(4);
    expect(commentary.lines.map((l) => l.ballSeq)).toEqual([1, 2]);
    await queue.stop();
    await run.stop();
  });
});
