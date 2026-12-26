import pg from "pg";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFeedManager, type FeedLimits, type FeedManager, type FeedStore, type SubscriberSink } from "../../src/modules/realtime/realtime.feed.js";
import { type BallNotificationListener, startBallNotificationListener } from "../../src/modules/realtime/realtime.listener.js";
import { createSimulatorRepository } from "../../src/modules/simulator/simulator.repository.js";
import { prisma, resetDatabase } from "../support/db.js";
import { directTestUrl } from "../support/direct-test-url.js";
import { seedHistory } from "../support/seed-history.js";
import { simulateMatch } from "../support/simulated-match.js";

/**
 * Feeds end to end on the dedicated TEST database (guarded): real
 * persistDelivery -> transactional NOTIFY -> listener -> feed -> subscribers.
 * No WebSocket layer.
 */
vi.setConfig({ testTimeout: 90_000 });

const MATCH_ID = "feed-it";
const MATCH = simulateMatch({ matchId: MATCH_ID, seed: 12, deliveries: 60 });
const repo = createSimulatorRepository(prisma);
const DIRECT_URL = directTestUrl();
const cleanups: (() => Promise<void>)[] = [];

/** One application instance: its own listener and feed manager. */
async function startInstance(
  name: string,
  reconnectBaseDelayMs = 100,
  options: { store?: FeedStore; limits?: Partial<FeedLimits> } = {},
): Promise<{ manager: FeedManager; listener: BallNotificationListener }> {
  const manager = createFeedManager({ store: options.store ?? repo, limits: options.limits, log: () => {} });
  const listener = startBallNotificationListener({
    connectionString: DIRECT_URL,
    name: `feed-${name}`,
    timing: { reconnectBaseDelayMs, reconnectMaxDelayMs: Math.max(400, reconnectBaseDelayMs) },
    onNotification: (n) => manager.onNotification(n),
    onConnected: (e) => manager.onListenerConnected(e),
    log: () => {},
  });
  cleanups.push(async () => {
    await listener.stop();
    await manager.stop();
  });
  expect(await listener.ready).toBe(true);
  return { manager, listener };
}

class CollectingSink implements SubscriberSink {
  readonly messages: { type: string; seq?: number; receivedAt: number; [key: string]: unknown }[] = [];
  closedWith: string | null = null;
  send(data: string): void {
    this.messages.push({ ...JSON.parse(data), receivedAt: Date.now() });
  }
  close(reason: string): void {
    this.closedWith = reason;
  }
  balls(): number[] {
    return this.messages.filter((m) => m.type === "ball").map((m) => m.seq!);
  }
}

let persisted = 0;
/** Persists the next delivery through the real repository; returns when committed. */
async function persistNext(): Promise<number> {
  const seq = persisted + 1;
  await repo.persistDelivery({ matchId: MATCH_ID, expectedLastSeq: persisted, delivery: MATCH.deliveries[seq - 1]!, nextState: MATCH.before[seq]! });
  persisted = seq;
  return seq;
}

async function waitUntil(predicate: () => boolean, what: string, timeoutMs = 20_000): Promise<void> {
  const startedAt = Date.now();
  while (!predicate()) {
    if (Date.now() - startedAt > timeoutMs) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

beforeEach(async () => {
  await resetDatabase();
  persisted = 0;
  await repo.createMatchWithState({ matchId: MATCH_ID, name: "Feed IT" });
});

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((c) => c()));
});

afterAll(async () => {
  await resetDatabase();
  await prisma.$disconnect();
});

describe("feeds with PostgreSQL notifications", () => {
  it("sends ready, then each persisted ball in order, within one second", async () => {
    for (let i = 0; i < 3; i += 1) await persistNext();
    const { manager } = await startInstance("a");
    const sink = new CollectingSink();
    manager.subscribe({ matchId: MATCH_ID, since: null, sink });
    await waitUntil(() => sink.messages.length === 1, "ready");
    expect(sink.messages[0]).toMatchObject({ type: "ready", lastSeq: 3 });

    for (let i = 0; i < 4; i += 1) {
      const seq = await persistNext();
      const committedAt = Date.now();
      await waitUntil(() => sink.balls().includes(seq), `ball ${seq}`);
      const latency = sink.messages.find((m) => m.seq === seq)!.receivedAt - committedAt;
      expect(latency).toBeLessThan(1_000);
    }
    expect(sink.balls()).toEqual([4, 5, 6, 7]);
  });

  it("replays a reconnect while balls are being persisted: every ball once, in order", async () => {
    for (let i = 0; i < 15; i += 1) await persistNext();
    const { manager } = await startInstance("a");
    const live = new CollectingSink();
    manager.subscribe({ matchId: MATCH_ID, since: null, sink: live });
    await waitUntil(() => live.messages.length === 1, "the live subscriber");

    const writing = (async () => {
      for (let i = 0; i < 10; i += 1) await persistNext();
    })();
    const sink = new CollectingSink();
    manager.subscribe({ matchId: MATCH_ID, since: 4, sink });
    await writing;
    await waitUntil(() => sink.balls().at(-1) === 25 && live.balls().at(-1) === 25, "all 25 balls");

    expect(sink.balls()).toEqual(range(5, 25));
    const resumed = sink.messages.find((m) => m.type === "resumed")!;
    expect(resumed).toMatchObject({ requestedSince: 4 });
    const boundary = resumed.replayedThroughSeq as number;
    const resumedAt = sink.messages.indexOf(resumed);
    expect(sink.messages.slice(0, resumedAt).map((m) => m.seq)).toEqual(range(5, boundary));
    expect(live.balls()).toEqual(range(16, 25));
  });

  it("lets two instances broadcast the same sequence independently", async () => {
    const one = await startInstance("one");
    const two = await startInstance("two");
    const a = new CollectingSink();
    const b = new CollectingSink();
    one.manager.subscribe({ matchId: MATCH_ID, since: null, sink: a });
    two.manager.subscribe({ matchId: MATCH_ID, since: null, sink: b });
    await waitUntil(() => a.messages.length === 1 && b.messages.length === 1, "both ready");

    for (let i = 0; i < 5; i += 1) await persistNext();
    await waitUntil(() => a.balls().length === 5 && b.balls().length === 5, "five balls on both");
    expect(a.balls()).toEqual(range(1, 5));
    expect(b.balls()).toEqual(range(1, 5));
  });

  it("recovers balls persisted while the listener was disconnected (catch-up)", async () => {
    // A long reconnect delay keeps the listener disconnected while balls commit.
    const { manager, listener } = await startInstance("a", 3_000);
    const sink = new CollectingSink();
    manager.subscribe({ matchId: MATCH_ID, since: null, sink });
    await waitUntil(() => sink.messages.length === 1, "ready");

    const admin = new pg.Client({ connectionString: DIRECT_URL, application_name: "krikbuzz-feed-test-admin" });
    admin.on("error", () => {});
    await admin.connect();
    try {
      await admin.query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = 'krikbuzz-ball-listener-feed-a'");
      await waitUntil(() => !listener.isListening, "the listener to notice the lost connection");
      for (let i = 0; i < 3; i += 1) await persistNext(); // no listener: these notifications are lost
      expect(sink.balls()).toEqual([]);
      await waitUntil(() => listener.isListening, "the reconnection");
      await waitUntil(() => sink.balls().length === 3, "the missed balls after catch-up");
      expect(sink.balls()).toEqual([1, 2, 3]);
    } finally {
      await admin.end();
    }
  });
});

describe("replay limits with PostgreSQL (M2)", () => {
  const REPLAY_ID = "replay-it";
  const HISTORY = simulateMatch({ matchId: REPLAY_ID, seed: 23, deliveries: 1_010 });

  /** Persists the next live ball of the seeded match through the real repository (with NOTIFY). */
  async function persistReplayBall(seq: number): Promise<void> {
    await repo.persistDelivery({ matchId: REPLAY_ID, expectedLastSeq: seq - 1, delivery: HISTORY.deliveries[seq - 1]!, nextState: HISTORY.before[seq]! });
  }

  /** The repository, counting replay reads (cursor below `below`) in flight at once. */
  function countingStore(below: number) {
    const counts = { active: 0, max: 0 };
    const store: FeedStore = {
      loadMatchSnapshot: (matchId) => repo.loadMatchSnapshot(matchId),
      async loadDeliveriesAfter(matchId, after, limit) {
        const replay = after < below;
        if (replay) counts.max = Math.max(counts.max, ++counts.active);
        try {
          return await repo.loadDeliveriesAfter(matchId, after, limit);
        } finally {
          if (replay) counts.active -= 1;
        }
      },
    };
    return { store, counts };
  }

  it("replays exactly 1000 stored balls, then resumed", async () => {
    await seedHistory(HISTORY, 1_000);
    const { manager } = await startInstance("replay-1000");
    const sink = new CollectingSink();
    manager.subscribe({ matchId: REPLAY_ID, since: 0, sink });
    await waitUntil(() => sink.messages.some((m) => m.type === "resumed"), "resumed");
    expect(sink.balls()).toEqual(range(1, 1_000));
    expect(sink.messages.at(-1)).toMatchObject({ type: "resumed", requestedSince: 0, replayedThroughSeq: 1_000 });
    expect(sink.messages.some((m) => m.type === "ready")).toBe(false);
  });

  it("sends the snapshot with resumeRejected for 1001 behind, then live balls from H + 1", async () => {
    await seedHistory(HISTORY, 1_001);
    const { manager } = await startInstance("replay-1001");
    const sink = new CollectingSink();
    manager.subscribe({ matchId: REPLAY_ID, since: 0, sink });
    await waitUntil(() => sink.messages.length === 1, "ready");
    expect(sink.messages[0]).toMatchObject({
      type: "ready",
      matchId: REPLAY_ID,
      lastSeq: 1_001,
      resumeRejected: { requestedSince: 0, reason: "replay_too_large" },
      state: { legalBalls: HISTORY.before[1_001]!.legalBalls, runs: HISTORY.before[1_001]!.runs },
    });

    for (const seq of [1_002, 1_003, 1_004]) await persistReplayBall(seq);
    await waitUntil(() => sink.balls().length === 3, "three live balls");
    expect(sink.balls()).toEqual([1_002, 1_003, 1_004]);
    expect(sink.messages.filter((m) => m.type === "ready")).toHaveLength(1);
  });

  it("delivers balls committed while the fallback starts exactly once, after the snapshot", async () => {
    await seedHistory(HISTORY, 1_001);
    const { manager } = await startInstance("replay-overlap");
    const sink = new CollectingSink();
    manager.subscribe({ matchId: REPLAY_ID, since: 0, sink });
    // Committed concurrently with the subscription start: some may be in the snapshot, some after it.
    for (const seq of [1_002, 1_003, 1_004, 1_005]) await persistReplayBall(seq);
    await waitUntil(() => sink.messages[0] !== undefined && (sink.messages[0].lastSeq as number) + sink.balls().length === 1_005, "every ball");
    const ready = sink.messages[0]!;
    expect(ready).toMatchObject({ type: "ready", resumeRejected: { requestedSince: 0 } });
    expect(sink.balls()).toEqual(range((ready.lastSeq as number) + 1, 1_005));
  });

  it("runs concurrent replays at most maxConcurrentReplays at a time, all complete and in order", async () => {
    await seedHistory(HISTORY, 600);
    const { store, counts } = countingStore(600);
    const { manager } = await startInstance("replay-concurrent", 100, { store, limits: { maxConcurrentReplays: 2 } });
    const sinks = range(0, 9).map(() => new CollectingSink());
    sinks.forEach((sink, i) => manager.subscribe({ matchId: REPLAY_ID, since: i * 10, sink })); // 2 pages each
    await waitUntil(() => sinks.every((sink) => sink.messages.some((m) => m.type === "resumed")), "every replay", 60_000);
    sinks.forEach((sink, i) => expect(sink.balls()).toEqual(range(i * 10 + 1, 600)));
    expect(counts.max).toBeLessThanOrEqual(2);
    expect(counts.max).toBeGreaterThan(0);
    expect(manager.replayStats()).toEqual({ active: 0, waiting: 0 });
  });

  it("turns away a replay beyond the waiting queue as replay_busy and completes the others", async () => {
    await seedHistory(HISTORY, 100);
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    const store: FeedStore = {
      loadMatchSnapshot: (matchId) => repo.loadMatchSnapshot(matchId),
      // Replay reads wait for the gate, so the first holds the only slot.
      loadDeliveriesAfter: async (matchId, after, limit) => {
        if (after < 100) await gate;
        return repo.loadDeliveriesAfter(matchId, after, limit);
      },
    };
    const { manager } = await startInstance("replay-busy", 100, { store, limits: { maxConcurrentReplays: 1, maxReplayWaiters: 1 } });
    const sinks = range(0, 2).map(() => new CollectingSink());
    sinks.forEach((sink, i) => manager.subscribe({ matchId: REPLAY_ID, since: i, sink }));
    await waitUntil(() => sinks.some((sink) => sink.closedWith === "replay_busy"), "a replay to be turned away");
    expect(manager.replayStats()).toEqual({ active: 1, waiting: 1 });
    const busy = sinks.filter((sink) => sink.closedWith === "replay_busy");
    expect(busy).toHaveLength(1);
    expect(busy[0]!.messages).toEqual([]);

    open();
    const served = sinks.filter((sink) => sink.closedWith === null);
    await waitUntil(() => served.every((sink) => sink.messages.some((m) => m.type === "resumed")), "the other replays");
    for (const sink of served) expect(sink.balls()).toEqual(range(sinks.indexOf(sink) + 1, 100));
    expect(manager.replayStats()).toEqual({ active: 0, waiting: 0 });
  });
});
