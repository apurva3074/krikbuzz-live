import pg from "pg";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFeedManager, type FeedManager, type SubscriberSink } from "../../src/modules/realtime/realtime.feed.js";
import { type BallNotificationListener, startBallNotificationListener } from "../../src/modules/realtime/realtime.listener.js";
import { createSimulatorRepository } from "../../src/modules/simulator/simulator.repository.js";
import { prisma, resetDatabase } from "../support/db.js";
import { directTestUrl } from "../support/direct-test-url.js";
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
): Promise<{ manager: FeedManager; listener: BallNotificationListener }> {
  const manager = createFeedManager({ store: repo, log: () => {} });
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
