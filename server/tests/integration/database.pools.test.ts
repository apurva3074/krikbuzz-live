import pg from "pg";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "../../src/generated/prisma/client.js";
import { resolvePool } from "../../src/lib/databasePool.js";
import { disconnectDatabases } from "../../src/lib/prisma.js";
import { createFeedManager, type FeedManager, type FeedStore, type SubscriberSink } from "../../src/modules/realtime/realtime.feed.js";
import { createSimulatorRepository } from "../../src/modules/simulator/simulator.repository.js";
import { prisma, resetDatabase } from "../support/db.js";
import { directTestUrl } from "../support/direct-test-url.js";
import { seedHistory } from "../support/seed-history.js";
import { simulateMatch } from "../support/simulated-match.js";

/**
 * Pool isolation, read admission and pool exhaustion on the dedicated TEST
 * database (guarded). Every test builds its own small pools from the test
 * DATABASE_URL, so saturation is deterministic.
 */
vi.setConfig({ testTimeout: 90_000 });

const MATCH_ID = "pools-it";
const MATCH = simulateMatch({ matchId: MATCH_ID, seed: 41, deliveries: 300 });
const TEST_URL = process.env.DATABASE_URL!;
const clients: PrismaClient[] = [];
const managers: FeedManager[] = [];

/** A Prisma client with its own small pool on the test database. */
function poolClient(connectionLimit: number, poolTimeoutSeconds: number, url = TEST_URL): PrismaClient {
  const client = new PrismaClient({ datasourceUrl: resolvePool(url, { connectionLimit, poolTimeoutSeconds, fixedSize: true }).url });
  clients.push(client);
  return client;
}

const sleepSql = (seconds: number) => `SELECT 1 AS slept FROM pg_sleep(${seconds})`;
/** Occupies `count` connections of the client for `seconds`; failures (pool timeouts) are ignored. */
const occupy = (client: PrismaClient, count: number, seconds: number) =>
  Promise.allSettled(Array.from({ length: count }, () => client.$queryRawUnsafe(sleepSql(seconds))));

class CollectingSink implements SubscriberSink {
  readonly messages: { type: string; seq?: number; [key: string]: unknown }[] = [];
  closedWith: string | null = null;
  send(data: string): void {
    this.messages.push(JSON.parse(data));
  }
  close(reason: string): void {
    this.closedWith = reason;
  }
  balls(): number[] {
    return this.messages.filter((m) => m.type === "ball").map((m) => m.seq!);
  }
}

function manager(store: FeedStore, limits = {}): FeedManager {
  const created = createFeedManager({ store, limits, log: () => {} });
  managers.push(created);
  return created;
}

/**
 * The store, counting subscriber reads in flight at once: snapshots, and page
 * reads with a cursor below `replayBelow` (replay pages). Other page reads
 * (the feed's own fetch, outside the subscriber budget) are counted apart.
 */
function countingStore(store: FeedStore, replayBelow = Number.POSITIVE_INFINITY) {
  const counts = { active: 0, max: 0, snapshots: 0, feedFetches: 0 };
  const track = async <T>(work: () => Promise<T>): Promise<T> => {
    counts.max = Math.max(counts.max, ++counts.active);
    try {
      return await work();
    } finally {
      counts.active -= 1;
    }
  };
  const counted: FeedStore = {
    loadMatchSnapshot: (matchId) => {
      counts.snapshots += 1;
      return track(() => store.loadMatchSnapshot(matchId));
    },
    loadDeliveriesAfter: (matchId, after, limit) => {
      if (after >= replayBelow) {
        counts.feedFetches += 1;
        return store.loadDeliveriesAfter(matchId, after, limit);
      }
      return track(() => store.loadDeliveriesAfter(matchId, after, limit));
    },
  };
  return { store: counted, counts };
}

async function waitUntil(predicate: () => boolean, what: string, timeoutMs = 30_000): Promise<void> {
  const startedAt = Date.now();
  while (!predicate()) {
    if (Date.now() - startedAt > timeoutMs) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
const persistArgs = (seq: number) => ({ matchId: MATCH_ID, expectedLastSeq: seq - 1, delivery: MATCH.deliveries[seq - 1]!, nextState: MATCH.before[seq]! });

beforeEach(async () => {
  await resetDatabase();
});

afterEach(async () => {
  await Promise.all(managers.splice(0).map((m) => m.stop()));
  await disconnectDatabases(clients.splice(0));
});

afterAll(async () => {
  await resetDatabase();
  await prisma.$disconnect();
});

describe("simulator pool isolation", () => {
  it("keeps simulator writes fast while the realtime pool is saturated, where the shared pool would fail them", async () => {
    await seedHistory(MATCH, 100);
    const realtime = poolClient(2, 2);
    const simulator = poolClient(1, 5);
    await Promise.all([realtime.$queryRawUnsafe("SELECT 1 AS one"), simulator.$queryRawUnsafe("SELECT 1 AS one")]);

    // Saturate the realtime pool: 2 connections busy for 6 s, 6 more queries queued behind them.
    const saturation = occupy(realtime, 8, 6);
    await new Promise((resolve) => setTimeout(resolve, 300));

    // On the shared (realtime) pool, a write cannot even start in time.
    const shared = await createSimulatorRepository(realtime).persistDelivery(persistArgs(101)).catch((e: unknown) => e);
    expect(shared).toMatchObject({ code: "POOL_EXHAUSTED" });

    // On its own pool, every write completes promptly.
    const simulatorRepository = createSimulatorRepository(simulator);
    for (const seq of [101, 102, 103]) {
      const startedAt = Date.now();
      await simulatorRepository.persistDelivery(persistArgs(seq));
      expect(Date.now() - startedAt).toBeLessThan(4_000);
    }
    expect((await prisma.matchState.findUnique({ where: { matchId: MATCH_ID } }))!.lastSeq).toBe(103);
    await saturation;
  });
});

describe("realtime read admission with PostgreSQL", () => {
  it("never runs more than 8 reads at once, queues at most 64, turns away the rest, and serves the admitted in order", async () => {
    await seedHistory(MATCH, 200);
    const { store, counts } = countingStore(createSimulatorRepository(prisma), 200);
    const feeds = manager(store);
    const sinks = range(0, 99).map(() => new CollectingSink());
    sinks.forEach((sink, i) => feeds.subscribe({ matchId: MATCH_ID, since: i % 2 === 0 ? null : i, sink }));
    const sampled = { active: 0, waiting: 0 };
    await waitUntil(() => {
      const stats = feeds.readStats();
      sampled.active = Math.max(sampled.active, stats.active);
      sampled.waiting = Math.max(sampled.waiting, stats.waiting);
      return sinks.every((sink) => sink.closedWith !== null || sink.messages.some((m) => m.type === "ready" || m.type === "resumed"));
    }, "every subscriber to be served or turned away", 60_000);

    expect(sinks.slice(72).every((sink) => sink.closedWith === "replay_busy")).toBe(true);
    sinks.slice(0, 72).forEach((sink, i) => {
      expect(sink.closedWith).toBeNull();
      if (i % 2 === 0) expect(sink.messages[0]).toMatchObject({ type: "ready", lastSeq: 200 });
      else expect(sink.balls()).toEqual(range(i + 1, 200));
    });
    expect(counts.max).toBeLessThanOrEqual(8);
    expect(sampled.active).toBeLessThanOrEqual(8);
    expect(sampled.waiting).toBeLessThanOrEqual(64);
    expect(counts.snapshots).toBe(72); // the turned-away never read
    expect(counts.feedFetches).toBeGreaterThan(0); // the feed's own fetch ran, outside the budget
    await waitUntil(() => feeds.readStats().active === 0 && feeds.readStats().waiting === 0, "all permits back");
  });
});

describe("pool exhaustion with PostgreSQL", () => {
  // The cold-pool form of the timeout (an initialization error, before the
  // pool's first connection) cannot be produced deterministically here: which
  // of two concurrent queries gets the first connection is up to Prisma. Its
  // shape is covered by tests/unit/prismaErrors.test.ts.
  it("sheds a subscriber whose snapshot finds the pool exhausted (P2024), after a single attempt", async () => {
    await seedHistory(MATCH, 10);
    const client = poolClient(1, 1);
    await client.$queryRawUnsafe("SELECT 1 AS one"); // connected before the pool is held
    const { store, counts } = countingStore(createSimulatorRepository(client));
    const feeds = manager(store);
    const hold = occupy(client, 1, 4); // takes the only connection
    await new Promise((resolve) => setTimeout(resolve, 200));
    const sink = new CollectingSink();
    feeds.subscribe({ matchId: MATCH_ID, since: null, sink });
    await waitUntil(() => sink.closedWith !== null, "the subscriber to be closed");
    expect(sink.closedWith).toBe("overloaded");
    expect(counts.snapshots).toBe(1); // no retry amplification
    expect(sink.messages).toEqual([]);
    await hold;
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    expect(counts.snapshots).toBe(1);
  });

  it("still retries a genuine outage (an unreachable server) before closing as unavailable", async () => {
    const unreachable = poolClient(1, 5, "postgresql://nobody:nothing@127.0.0.1:1/none?connect_timeout=1");
    const { store, counts } = countingStore(createSimulatorRepository(unreachable));
    const feeds = manager(store, { retryBaseDelayMs: 50, retryMaxDelayMs: 100 });
    const sink = new CollectingSink();
    feeds.subscribe({ matchId: MATCH_ID, since: null, sink });
    await waitUntil(() => sink.closedWith !== null, "the subscriber to be closed");
    expect(sink.closedWith).toBe("unavailable");
    expect(counts.snapshots).toBe(5); // maxSyncAttempts
  });
});

describe("client lifecycle", () => {
  /** Server connections whose application_name is `tag` (via the direct endpoint, where they are visible). */
  async function withWatcher<T>(run: (count: (tag: string) => Promise<number>) => Promise<T>): Promise<T> {
    const watcher = new pg.Client({ connectionString: directTestUrl() });
    await watcher.connect();
    try {
      return await run(async (tag) =>
        Number((await watcher.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE application_name = $1", [tag])).rows[0].n),
      );
    } finally {
      await watcher.end();
    }
  }
  const tagged = (tag: string, connectionLimit: number) => {
    const url = new URL(directTestUrl());
    url.searchParams.set("application_name", tag);
    return poolClient(connectionLimit, 10, url.toString());
  };
  const eventually = async (read: () => Promise<number>, expected: number) => {
    const startedAt = Date.now();
    let value = await read();
    while (value !== expected && Date.now() - startedAt < 10_000) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      value = await read();
    }
    return value;
  };

  it("opens no connection until the first query, then only as many as the load needs (lazy pools)", async () => {
    await withWatcher(async (count) => {
      const tag = `m3-lazy-${Date.now()}`;
      const client = tagged(tag, 3);
      expect(await count(tag)).toBe(0);
      await client.$queryRawUnsafe("SELECT 1 AS one");
      expect(await count(tag)).toBe(1);
      await occupy(client, 3, 0.5);
      expect(await count(tag)).toBe(3);
    });
  });

  it("disconnects several clients cleanly, closing every connection they opened", async () => {
    await withWatcher(async (count) => {
      const tagA = `m3-a-${Date.now()}`;
      const tagB = `m3-b-${Date.now()}`;
      const a = tagged(tagA, 2);
      const b = tagged(tagB, 3);
      await Promise.all([occupy(a, 2, 0.3), occupy(b, 3, 0.3)]);
      expect([await count(tagA), await count(tagB)]).toEqual([2, 3]);
      await disconnectDatabases([a, b]);
      expect([await eventually(() => count(tagA), 0), await eventually(() => count(tagB), 0)]).toEqual([0, 0]);
    });
  });
});
