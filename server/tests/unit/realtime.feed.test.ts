import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ZodError } from "zod";
import {
  createFeedManager,
  type FeedLimits,
  type FeedManager,
  type FeedManagerOptions,
  type FeedStore,
  type SubscriberCloseReason,
  type SubscriberSink,
} from "../../src/modules/realtime/realtime.feed.js";
import type { Delivery } from "../../src/modules/scoring/scoring.types.js";
import { DEMO_INNINGS_CONFIG } from "../../src/modules/simulator/simulator.config.js";
import { SimulatorRepositoryError, SimulatorStateError } from "../../src/modules/simulator/simulator.errors.js";
import type { MatchSnapshot } from "../../src/modules/simulator/simulator.repository.js";
import { createPlayerDirectory } from "../../src/modules/teams/players.directory.js";
import { simulateMatch } from "../support/simulated-match.js";

const MATCH = simulateMatch({ matchId: "demo", seed: 5, deliveries: 1_300 });

/** In-memory store over a simulated match; `visible` balls are "committed". */
class FakeStore implements FeedStore {
  visible = 0;
  readonly deliveryCalls: { after: number; limit: number }[] = [];
  /** For each delivery read: committed balls after its cursor (how far behind it starts). */
  readonly readBacklogs: number[] = [];
  snapshotCalls = 0;
  activeDeliveryCalls = 0;
  maxActiveDeliveryCalls = 0;
  hidden = new Set<number>();
  /** Seqs returned corrupted (runsBat -1), so serializing them fails. */
  corrupt = new Set<number>();
  beforeDeliveries: ((after: number) => Promise<void> | void) | null = null;
  beforeSnapshot: (() => Promise<void> | void) | null = null;
  /** Runs once the snapshot has been read (e.g. to commit balls right after it). */
  afterSnapshot: (() => void) | null = null;

  commit(count: number): void {
    this.visible += count;
  }

  async loadDeliveriesAfter(matchId: string, after: number, limit: number): Promise<Delivery[]> {
    this.deliveryCalls.push({ after, limit });
    this.readBacklogs.push(this.visible - after);
    this.activeDeliveryCalls += 1;
    this.maxActiveDeliveryCalls = Math.max(this.maxActiveDeliveryCalls, this.activeDeliveryCalls);
    try {
      await this.beforeDeliveries?.(after);
      if (matchId !== "demo") return [];
      return MATCH.deliveries
        .slice(0, this.visible)
        .filter((d) => d.seq > after && !this.hidden.has(d.seq))
        .slice(0, limit)
        .map((d) => (this.corrupt.has(d.seq) ? { ...d, runsBat: -1 } : d));
    } finally {
      this.activeDeliveryCalls -= 1;
    }
  }

  async loadMatchSnapshot(matchId: string): Promise<MatchSnapshot | null> {
    this.snapshotCalls += 1;
    await this.beforeSnapshot?.();
    if (matchId !== "demo") return null;
    const state = this.visible < MATCH.deliveries.length ? MATCH.before[this.visible]! : MATCH.current;
    const snapshot = { match: { id: "demo", name: "Demo", status: "LIVE" as const }, state, config: { ...DEMO_INNINGS_CONFIG }, lastSeq: this.visible };
    this.afterSnapshot?.();
    return snapshot;
  }
}

type Mode = "immediate" | "never" | "throw" | { delayMs: number };

/** Records every message; can be slow, stalled or failing. */
class FakeSink implements SubscriberSink {
  readonly messages: { type: string; seq?: number; [key: string]: unknown }[] = [];
  closedWith: SubscriberCloseReason | null = null;
  constructor(public mode: Mode = "immediate") {}

  send(data: string): void | Promise<void> {
    const message = JSON.parse(data);
    if (this.mode === "never") return new Promise(() => {});
    if (this.mode === "throw") throw new Error("socket gone");
    if (this.mode !== "immediate") {
      const { delayMs } = this.mode;
      return new Promise((resolve) =>
        setTimeout(() => {
          this.messages.push(message);
          resolve();
        }, delayMs),
      );
    }
    this.messages.push(message);
  }

  close(reason: SubscriberCloseReason): void {
    this.closedWith = reason;
  }

  balls(): number[] {
    return this.messages.filter((m) => m.type === "ball").map((m) => m.seq!);
  }

  types(): string[] {
    return this.messages.map((m) => m.type);
  }
}

const range = (from: number, to: number) => Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => from + i);
const flush = () => vi.advanceTimersByTimeAsync(0);

let manager: FeedManager;
let store: FakeStore;
const logs: string[] = [];

function setUp(limits: Partial<FeedLimits> = {}, extra: Partial<FeedManagerOptions> = {}): void {
  store = new FakeStore();
  manager = createFeedManager({ store, limits, log: (line) => logs.push(line), ...extra });
}

/** Commits `count` balls and notifies, as persistDelivery + the listener would. */
async function commitAndNotify(count: number): Promise<void> {
  store.commit(count);
  manager.onNotification({ matchId: "demo", seq: store.visible });
  await flush();
}

beforeEach(() => {
  vi.useFakeTimers();
  logs.length = 0;
  setUp();
});

afterEach(async () => {
  await manager.stop();
  vi.useRealTimers();
});

describe("fresh connections", () => {
  it("sends ready with the snapshot cursor, then only balls after it", async () => {
    store.commit(10);
    const sink = new FakeSink();
    const sub = manager.subscribe({ matchId: "demo", since: null, sink });
    await flush();

    expect(sink.types()).toEqual(["ready"]);
    expect(sink.messages[0]).toMatchObject({ type: "ready", matchId: "demo", lastSeq: 10 });
    expect(sub.state).toBe("live");
    expect(sub.lastSentSeq).toBe(10);

    await commitAndNotify(3);
    expect(sink.balls()).toEqual([11, 12, 13]);
  });

  it("shares one feed and one fetch per notification across many subscribers", async () => {
    store.commit(5);
    const sinks = [new FakeSink(), new FakeSink(), new FakeSink()];
    for (const sink of sinks) manager.subscribe({ matchId: "demo", since: null, sink });
    await flush();
    expect(manager.stats()).toEqual([{ matchId: "demo", lastFetchedSeq: 5, subscribers: 3, fetching: false }]);
    const callsBefore = store.deliveryCalls.length;

    await commitAndNotify(2);
    expect(store.deliveryCalls.length - callsBefore).toBe(1);
    for (const sink of sinks) expect(sink.balls()).toEqual([6, 7]);
  });

  it("closes the subscription for an unknown match", async () => {
    const sink = new FakeSink();
    const sub = manager.subscribe({ matchId: "ghost", since: null, sink });
    await expect(sub.closed).resolves.toBe("match_not_found");
    expect(sink.closedWith).toBe("match_not_found");
    expect(manager.stats()).toEqual([]);
  });
});

describe("notifications", () => {
  beforeEach(async () => {
    store.commit(3);
    manager.subscribe({ matchId: "demo", since: null, sink: new FakeSink() });
    await flush();
  });

  it("coalesces notifications that arrive during a fetch into one more pass", async () => {
    let release!: () => void;
    store.beforeDeliveries = () => new Promise<void>((resolve) => (release = resolve));
    const before = store.deliveryCalls.length;
    store.commit(1);
    for (let i = 0; i < 10; i += 1) manager.onNotification({ matchId: "demo", seq: store.visible });
    await flush();
    expect(store.deliveryCalls.length - before).toBe(1);

    store.beforeDeliveries = null;
    release();
    await flush();
    expect(store.deliveryCalls.length - before).toBe(2); // the coalesced follow-up pass
    expect(store.maxActiveDeliveryCalls).toBe(1);
  });

  it("ignores stale and duplicate notifications without fetching", async () => {
    const before = store.deliveryCalls.length;
    manager.onNotification({ matchId: "demo", seq: 3 });
    manager.onNotification({ matchId: "demo", seq: 1 });
    await flush();
    expect(store.deliveryCalls.length).toBe(before);
  });

  it("does not trust the notification's seq: it fetches and delivers only what PostgreSQL has", async () => {
    const sink = new FakeSink();
    manager.subscribe({ matchId: "demo", since: null, sink });
    await flush();
    manager.onNotification({ matchId: "demo", seq: 50 }); // nothing new is committed
    await flush();
    expect(sink.balls()).toEqual([]);
    expect(manager.stats()[0]!.lastFetchedSeq).toBe(3);
  });

  it("delivers each ball once despite repeated notifications", async () => {
    const sink = new FakeSink();
    manager.subscribe({ matchId: "demo", since: null, sink });
    await flush();
    store.commit(2);
    for (let i = 0; i < 5; i += 1) manager.onNotification({ matchId: "demo", seq: 5 });
    await flush();
    manager.onNotification({ matchId: "demo", seq: 5 });
    await flush();
    expect(sink.balls()).toEqual([4, 5]);
  });

  it("ignores notifications for matches without a feed", async () => {
    const before = store.deliveryCalls.length;
    manager.onNotification({ matchId: "other", seq: 9 });
    await flush();
    expect(store.deliveryCalls.length).toBe(before);
  });
});

describe("paging", () => {
  it("fetches sequential pages of at most 500 until a short page", async () => {
    setUp({ maxQueuedMessages: 5_000 });
    const sink = new FakeSink();
    manager.subscribe({ matchId: "demo", since: null, sink });
    await flush();
    const before = store.deliveryCalls.length;

    await commitAndNotify(1_200);
    expect(store.deliveryCalls.slice(before)).toEqual([
      { after: 0, limit: 500 },
      { after: 500, limit: 500 },
      { after: 1_000, limit: 500 },
    ]);
    expect(store.maxActiveDeliveryCalls).toBe(1);
    expect(sink.balls()).toEqual(range(1, 1_200));
  });

  it("rejects a page size above 500", () => {
    expect(() => createFeedManager({ store: new FakeStore(), limits: { pageSize: 501 } })).toThrow(RangeError);
  });
});

describe("reconnect replay", () => {
  it("replays (since, H], sends resumed, then live balls", async () => {
    store.commit(20);
    const sink = new FakeSink();
    manager.subscribe({ matchId: "demo", since: 12, sink });
    await flush();

    expect(sink.types()).toEqual([...Array(8).fill("ball"), "resumed"]);
    expect(sink.balls()).toEqual(range(13, 20));
    expect(sink.messages.at(-1)).toEqual({ type: "resumed", matchId: "demo", requestedSince: 12, replayedThroughSeq: 20 });

    await commitAndNotify(2);
    expect(sink.balls()).toEqual(range(13, 22));
  });

  it("sends an empty replay as resumed(H, H)", async () => {
    store.commit(9);
    const sink = new FakeSink();
    const sub = manager.subscribe({ matchId: "demo", since: 9, sink });
    await flush();
    expect(sink.messages).toEqual([{ type: "resumed", matchId: "demo", requestedSince: 9, replayedThroughSeq: 9 }]);
    expect(sub.state).toBe("live");
  });

  it("closes a cursor ahead of the persisted history", async () => {
    store.commit(4);
    const sink = new FakeSink();
    const sub = manager.subscribe({ matchId: "demo", since: 7, sink });
    await expect(sub.closed).resolves.toBe("invalid_cursor");
  });

  it("misses nothing committed while the replay runs, and sends nothing twice", async () => {
    store.commit(30);
    const live = new FakeSink();
    manager.subscribe({ matchId: "demo", since: null, sink: live }); // keeps the feed positioned
    await flush();

    // The replay's database reads are slow; balls commit (and are fetched by the feed) meanwhile.
    let release!: () => void;
    store.beforeDeliveries = (after) => (after < 30 ? new Promise<void>((resolve) => (release = resolve)) : undefined);
    const sink = new FakeSink();
    manager.subscribe({ matchId: "demo", since: 10, sink });
    await flush();
    store.beforeDeliveries = null;
    await commitAndNotify(5); // 31..35 buffered for the replaying subscriber
    release();
    await flush();

    expect(sink.balls()).toEqual(range(11, 35));
    const resumedAt = sink.types().indexOf("resumed");
    expect(sink.messages[resumedAt]).toMatchObject({ requestedSince: 10, replayedThroughSeq: 30 });
    expect(sink.messages.slice(0, resumedAt).every((m) => m.seq! <= 30)).toBe(true);
    expect(live.balls()).toEqual(range(31, 35));
  });

  it("de-duplicates balls that are both replayed and buffered", async () => {
    store.commit(10);
    manager.subscribe({ matchId: "demo", since: null, sink: new FakeSink() });
    await flush();

    // 11..12 commit while the reconnect is starting: the feed offers them to
    // its buffer AND they fall inside its replay (H = 12). Each is sent once.
    const sink = new FakeSink();
    manager.subscribe({ matchId: "demo", since: 5, sink });
    await commitAndNotify(2);
    await flush();
    expect(sink.messages.find((m) => m.type === "resumed")).toMatchObject({ replayedThroughSeq: 12 });
    expect(sink.balls()).toEqual(range(6, 12));
    expect(new Set(sink.balls()).size).toBe(sink.balls().length);
  });
});

describe("gaps and overflow", () => {
  it("never delivers past a gap in fetched deliveries; it retries until the history is contiguous", async () => {
    store.commit(2);
    const sink = new FakeSink();
    manager.subscribe({ matchId: "demo", since: null, sink });
    await flush();

    store.hidden.add(4); // seq 4 not visible yet: the page would read 3, 5
    await commitAndNotify(3);
    expect(sink.balls()).toEqual([]);
    expect(logs.some((l) => l.includes("expected seq 4, got 5"))).toBe(true);

    store.hidden.clear();
    await vi.advanceTimersByTimeAsync(500); // the first retry
    expect(sink.balls()).toEqual([3, 4, 5]);
  });

  it("recovers from PostgreSQL when the replay buffer overflows, losing nothing", async () => {
    setUp({ maxBufferedEvents: 3 });
    store.commit(20);
    manager.subscribe({ matchId: "demo", since: null, sink: new FakeSink() });
    await flush();

    let release!: () => void;
    store.beforeDeliveries = (after) => (after === 0 ? new Promise<void>((resolve) => (release = resolve)) : undefined);
    const sink = new FakeSink();
    const sub = manager.subscribe({ matchId: "demo", since: 0, sink });
    await flush();
    store.beforeDeliveries = null;
    await commitAndNotify(10); // 21..30: more than the 3-event buffer
    release();
    await flush();

    expect(sink.balls()).toEqual(range(1, 30));
    expect(sub.state).toBe("live");
    await commitAndNotify(1);
    expect(sink.balls().at(-1)).toBe(31);
  });

  it("falls back to PostgreSQL instead of dropping when a live queue is full", async () => {
    setUp({ maxQueuedMessages: 4 });
    const sink = new FakeSink({ delayMs: 10 });
    const sub = manager.subscribe({ matchId: "demo", since: null, sink });
    await vi.advanceTimersByTimeAsync(20);
    await commitAndNotify(25); // a burst far larger than the queue
    await vi.advanceTimersByTimeAsync(1_000);

    expect(sink.balls()).toEqual(range(1, 25));
    expect(sink.closedWith).toBeNull();
    expect(sub.state).toBe("live");
  });
});

describe("slow and failing subscribers", () => {
  it("isolates a stalled subscriber, closing it as a slow consumer, while others continue", async () => {
    setUp({ sendTimeoutMs: 5_000 });
    store.commit(1);
    const fast = new FakeSink();
    manager.subscribe({ matchId: "demo", since: null, sink: fast });
    const stalled = new FakeSink("never");
    const slowSub = manager.subscribe({ matchId: "demo", since: null, sink: stalled });
    await flush();

    await commitAndNotify(3);
    expect(fast.balls()).toEqual([2, 3, 4]);
    await vi.advanceTimersByTimeAsync(5_000);
    await expect(slowSub.closed).resolves.toBe("slow_consumer");
    await commitAndNotify(1);
    expect(fast.balls()).toEqual([2, 3, 4, 5]);
    expect(manager.stats()[0]!.subscribers).toBe(1);
  });

  it("closes a subscriber whose sink throws", async () => {
    const sink = new FakeSink("throw");
    const sub = manager.subscribe({ matchId: "demo", since: null, sink });
    await expect(sub.closed).resolves.toBe("send_failed");
  });

  it("never waits for a subscriber inside a notification callback", async () => {
    store.commit(1);
    const fast = new FakeSink();
    manager.subscribe({ matchId: "demo", since: null, sink: fast });
    manager.subscribe({ matchId: "demo", since: null, sink: new FakeSink("never") }); // stalled forever
    await flush();
    store.commit(1);
    // Synchronous and returns nothing to await, even with a stalled subscriber.
    expect(manager.onNotification({ matchId: "demo", seq: 2 })).toBeUndefined();
    await flush();
    expect(fast.balls()).toEqual([2]);
  });
});

describe("database failures", () => {
  it("retries a failed feed fetch with bounded backoff, then delivers", async () => {
    const sink = new FakeSink();
    manager.subscribe({ matchId: "demo", since: null, sink });
    await flush();
    let failures = 2;
    store.beforeDeliveries = () => {
      if (failures-- > 0) throw new SimulatorRepositoryError("DATABASE_ERROR", "connection reset");
    };
    await commitAndNotify(2);
    expect(sink.balls()).toEqual([]);
    await vi.advanceTimersByTimeAsync(500);
    expect(sink.balls()).toEqual([]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(sink.balls()).toEqual([1, 2]);
    expect(logs.filter((l) => l.includes("retrying in")).map((l) => /in (\d+) ms/.exec(l)![1])).toEqual(["500", "1000"]);
  });

  it("retries a subscriber's snapshot, then closes it as unavailable after the bounded attempts", async () => {
    setUp({ maxSyncAttempts: 3 });
    store.beforeSnapshot = () => {
      throw new SimulatorRepositoryError("DATABASE_ERROR", "down");
    };
    const sink = new FakeSink();
    const sub = manager.subscribe({ matchId: "demo", since: null, sink });
    await vi.advanceTimersByTimeAsync(500 + 1_000);
    await expect(sub.closed).resolves.toBe("unavailable");
    expect(store.snapshotCalls).toBe(3);
  });

  it("closes as unavailable on a non-retryable error (an inconsistent snapshot)", async () => {
    store.beforeSnapshot = () => {
      throw new SimulatorRepositoryError("INCONSISTENT_SNAPSHOT", "bad cursor");
    };
    const sub = manager.subscribe({ matchId: "demo", since: null, sink: new FakeSink() });
    await expect(sub.closed).resolves.toBe("unavailable");
    expect(store.snapshotCalls).toBe(1);
  });
});

describe("lifecycle and cleanup", () => {
  it("cleans up the feed when the last subscriber leaves, including a pending retry", async () => {
    const a = manager.subscribe({ matchId: "demo", since: null, sink: new FakeSink() });
    const b = manager.subscribe({ matchId: "demo", since: null, sink: new FakeSink() });
    await flush();
    store.beforeDeliveries = () => {
      throw new SimulatorRepositoryError("DATABASE_ERROR", "down");
    };
    await commitAndNotify(1); // the feed is now waiting to retry
    a.unsubscribe();
    expect(manager.stats()[0]!.subscribers).toBe(1);
    b.unsubscribe();
    expect(manager.stats()).toEqual([]);
    await flush();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stops a subscriber that disconnects during replay, sending nothing more", async () => {
    store.commit(10);
    let release!: () => void;
    store.beforeDeliveries = () => new Promise<void>((resolve) => (release = resolve));
    const sink = new FakeSink();
    const sub = manager.subscribe({ matchId: "demo", since: 2, sink });
    await flush();
    sub.unsubscribe();
    release();
    await flush();

    expect(sink.messages).toEqual([]);
    expect(sink.closedWith).toBeNull(); // the gateway initiated it
    await expect(sub.closed).resolves.toBe("unsubscribed");
    expect(manager.stats()).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stop() ends every subscription with 'shutdown' and leaves no timers", async () => {
    const sinks = [new FakeSink(), new FakeSink({ delayMs: 50 })];
    for (const sink of sinks) manager.subscribe({ matchId: "demo", since: null, sink });
    await manager.stop();
    await manager.stop();
    expect(sinks.map((s) => s.closedWith)).toEqual(["shutdown", "shutdown"]);
    expect(manager.stats()).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
    expect(() => manager.subscribe({ matchId: "demo", since: null, sink: new FakeSink() })).toThrow();
  });

  it.each([
    ["an empty matchId", "", null],
    ["a negative since", "demo", -1],
    ["a fractional since", "demo", 1.5],
  ])("rejects %s", (_label, matchId, since) => {
    expect(() => manager.subscribe({ matchId, since, sink: new FakeSink() })).toThrow(RangeError);
  });
});

describe("catch-up after the listener reconnects", () => {
  it("re-reads every active feed, recovering balls whose notifications were lost", async () => {
    store.commit(2);
    const sink = new FakeSink();
    manager.subscribe({ matchId: "demo", since: null, sink });
    await flush();

    store.commit(3); // committed while the listener was disconnected: no notifications
    await flush();
    expect(sink.balls()).toEqual([]);
    manager.onListenerConnected({ reconnect: true });
    manager.onListenerConnected({ reconnect: true }); // coalesced
    await flush();
    expect(sink.balls()).toEqual([3, 4, 5]);
    expect(store.maxActiveDeliveryCalls).toBe(1);
  });
});

/** Resolves after `n` microtasks (no timers). */
async function microtasks(n: number): Promise<void> {
  for (let i = 0; i < n; i += 1) await Promise.resolve();
}

const OFFSETS = range(0, 12);

describe("fetch requests while a fetch loop is ending (H1b)", () => {
  /** A live subscriber; then ball 1 is committed and its fetch started. */
  async function startFetchOfBallOne(): Promise<FakeSink> {
    const sink = new FakeSink();
    manager.subscribe({ matchId: "demo", since: null, sink });
    await flush();
    store.commit(1);
    manager.onNotification({ matchId: "demo", seq: 1 });
    return sink;
  }

  function expectSettled(sink: FakeSink): void {
    expect(sink.balls()).toEqual([1, 2]);
    expect(store.maxActiveDeliveryCalls).toBe(1); // never two fetches at once
    expect(manager.stats()).toEqual([{ matchId: "demo", lastFetchedSeq: 2, subscribers: 1, fetching: false }]);
  }

  it.each(OFFSETS)("never loses a notification arriving %i microtasks after a fetch started", async (offset) => {
    const sink = await startFetchOfBallOne();
    await microtasks(offset);
    store.commit(1);
    manager.onNotification({ matchId: "demo", seq: 2 });
    await flush(); // no further notification: ball 2 must arrive anyway
    expectSettled(sink);
  });

  it.each(OFFSETS)("never loses a listener catch-up arriving %i microtasks after a fetch started", async (offset) => {
    const sink = await startFetchOfBallOne();
    await microtasks(offset);
    store.commit(1);
    manager.onListenerConnected({ reconnect: true });
    await flush();
    expectSettled(sink);
  });
});

describe("live -> syncing transitions while a sync loop is ending (H1)", () => {
  /** Balls 1..3 are committed right after the snapshot (at seq 0) is read. */
  function commitThreeAfterSnapshot(): void {
    store.afterSnapshot = () => {
      store.afterSnapshot = null;
      store.commit(3);
    };
  }

  /** Commits up to seq 10, then asserts exactly-once ordered delivery and a live subscriber. */
  async function expectDeliversThroughTen(sink: FakeSink, sub: { state: string }, first: "ready" | "ball"): Promise<void> {
    await vi.advanceTimersByTimeAsync(500);
    await commitAndNotify(10 - store.visible);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(sink.types()[0]).toBe(first);
    expect(sink.balls()).toEqual(range(1, 10)); // in order, no gaps, no repeats
    expect(sink.closedWith).toBeNull();
    expect(sub.state).toBe("live"); // never left in "syncing"
  }

  it.each([1, 2, 3, 4])("recovers when a queue of %i fills right after the subscriber went live", async (maxQueuedMessages) => {
    setUp({ maxQueuedMessages });
    commitThreeAfterSnapshot();
    const sink = new FakeSink({ delayMs: 5 });
    const sub = manager.subscribe({ matchId: "demo", since: null, sink });
    await expectDeliversThroughTen(sink, sub, "ready");
  });

  it.each(OFFSETS)("recovers when the feed's offer lands %i microtasks after going live", async (offset) => {
    setUp({ maxQueuedMessages: 2 });
    commitThreeAfterSnapshot();
    store.beforeDeliveries = () => microtasks(offset);
    const sink = new FakeSink({ delayMs: 5 });
    const sub = manager.subscribe({ matchId: "demo", since: null, sink });
    await expectDeliversThroughTen(sink, sub, "ready");
  });

  it.each(OFFSETS)("delivers every ball once, in order, when several arrive during a resync (offset %i)", async (offset) => {
    setUp({ maxQueuedMessages: 2 });
    store.commit(2);
    const sink = new FakeSink({ delayMs: 5 });
    const sub = manager.subscribe({ matchId: "demo", since: 0, sink });
    store.beforeDeliveries = () => microtasks(offset);
    // Balls committed one by one while the reconnect is replaying and syncing.
    for (let i = 0; i < 4; i += 1) {
      await vi.advanceTimersByTimeAsync(3);
      await commitAndNotify(1);
    }
    await expectDeliversThroughTen(sink, sub, "ball");
    expect(sink.types().filter((t) => t === "resumed")).toHaveLength(1);
  });
});

describe("feed fetch failures (H2)", () => {
  /** A live subscriber at seq 2. */
  async function liveAtTwo(): Promise<{ sink: FakeSink; sub: ReturnType<FeedManager["subscribe"]> }> {
    store.commit(2);
    const sink = new FakeSink();
    const sub = manager.subscribe({ matchId: "demo", since: null, sink });
    await flush();
    expect(sub.state).toBe("live");
    store.deliveryCalls.length = 0; // count only the fetches that follow
    return { sink, sub };
  }

  /** Feed fetches after seq 2 throw `error` (subscribers' own reads are unaffected). */
  function failFeedFetchesWith(error: () => Error): void {
    store.beforeDeliveries = (after) => {
      if (after >= 2) throw error();
    };
  }

  /** The fatal-failure log line (not the retry logs, which may name DATABASE_ERROR). */
  const FATAL_LOG = /\[feed\] ERROR: feed demo /;

  const feedCalls = () => store.deliveryCalls.filter((c) => c.after === 2).length;

  /** After a fatal failure: closed, cleaned up, nothing more delivered, no timers. */
  async function expectFeedTerminated(sink: FakeSink, sub: ReturnType<FeedManager["subscribe"]>): Promise<void> {
    await expect(sub.closed).resolves.toBe("unavailable");
    expect(sink.closedWith).toBe("unavailable");
    expect(manager.stats()).toEqual([]);
    expect(logs.some((l) => FATAL_LOG.test(l))).toBe(true);
    const sent = sink.messages.length;
    store.beforeDeliveries = null;
    await commitAndNotify(2);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(sink.messages).toHaveLength(sent); // nothing after the failure
    expect(vi.getTimerCount()).toBe(0);
  }

  it.each([
    ["a SimulatorStateError (malformed row)", () => new SimulatorStateError("INVALID_RECORD", "malformed ball")],
    ["a ZodError", () => new ZodError([])],
    ["an INVALID_QUERY", () => new SimulatorRepositoryError("INVALID_QUERY", "bad arguments")],
    ["an unexpected error", () => new TypeError("bug")],
  ])("terminates every subscriber on %s after exactly one attempt", async (_label, error) => {
    const { sink, sub } = await liveAtTwo();
    failFeedFetchesWith(error);
    await commitAndNotify(1);
    expect(feedCalls()).toBe(1);
    await expectFeedTerminated(sink, sub);
  });

  it("terminates on a persisted ball that cannot be serialized", async () => {
    const { sink, sub } = await liveAtTwo();
    store.corrupt.add(3);
    await commitAndNotify(1);
    expect(feedCalls()).toBe(1);
    expect(sink.balls()).toEqual([]);
    store.corrupt.clear();
    await expectFeedTerminated(sink, sub);
  });

  it("retries a persistent sequence gap maxSyncAttempts times, then terminates", async () => {
    const { sink, sub } = await liveAtTwo();
    store.hidden.add(4); // the page reads 3, 5: a gap at 4
    await commitAndNotify(3);
    await vi.advanceTimersByTimeAsync(500 + 1_000 + 2_000 + 4_000 - 1);
    expect(feedCalls()).toBe(4);
    expect(sub.state).toBe("live"); // still retrying
    await vi.advanceTimersByTimeAsync(1);
    expect(feedCalls()).toBe(5); // DEFAULT maxSyncAttempts
    expect(sink.balls()).toEqual([]); // nothing past the gap, ever
    store.hidden.clear();
    await expectFeedTerminated(sink, sub);
  });

  it("resets the consecutive gap count after a successful fetch", async () => {
    setUp({ maxSyncAttempts: 3 });
    const { sink, sub } = await liveAtTwo();
    for (const first of [3, 6]) {
      store.hidden.add(first + 1);
      await commitAndNotify(3); // gap: attempt 1 fails
      await vi.advanceTimersByTimeAsync(500); // attempt 2 fails
      store.hidden.clear();
      await vi.advanceTimersByTimeAsync(1_000); // attempt 3 succeeds
      expect(sink.balls().at(-1)).toBe(first + 2);
    }
    expect(sink.balls()).toEqual(range(3, 8));
    expect(sub.state).toBe("live");
    expect(sink.closedWith).toBeNull();
  });

  it("keeps retrying a persistent DATABASE_ERROR (capped backoff), then recovers", async () => {
    const { sink, sub } = await liveAtTwo();
    failFeedFetchesWith(() => new SimulatorRepositoryError("DATABASE_ERROR", "connection refused"));
    await commitAndNotify(2);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sub.state).toBe("live");
    expect(sink.closedWith).toBeNull();
    const delays = logs.filter((l) => l.includes("retrying in")).map((l) => Number(/in (\d+) ms/.exec(l)![1]));
    expect(delays.length).toBeGreaterThan(5);
    expect(Math.max(...delays)).toBe(10_000); // capped
    store.beforeDeliveries = null;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(sink.balls()).toEqual([3, 4]);
    expect(sub.state).toBe("live");
  });

  it("terminates subscribers in every state, and none goes live afterwards", async () => {
    const { sink: liveSink, sub: live } = await liveAtTwo();
    let releaseSnapshot!: () => void;
    store.beforeSnapshot = () => new Promise<void>((resolve) => (releaseSnapshot = resolve));
    const startingSink = new FakeSink();
    const starting = manager.subscribe({ matchId: "demo", since: null, sink: startingSink }); // blocked in its snapshot
    await flush();
    store.beforeSnapshot = null;
    let releaseReplay!: () => void;
    store.beforeDeliveries = (after) => {
      if (after === 0) return new Promise<void>((resolve) => (releaseReplay = resolve)); // the replay of (0, 2]
      if (after >= 2) throw new SimulatorStateError("INVALID_RECORD", "malformed ball");
    };
    const replayingSink = new FakeSink();
    const replaying = manager.subscribe({ matchId: "demo", since: 0, sink: replayingSink }); // blocked mid-replay
    await flush();
    expect([live.state, starting.state, replaying.state]).toEqual(["live", "starting", "starting"]);

    await commitAndNotify(1); // the feed's fetch fails fatally
    for (const sub of [live, starting, replaying]) await expect(sub.closed).resolves.toBe("unavailable");
    for (const sink of [liveSink, startingSink, replayingSink]) expect(sink.closedWith).toBe("unavailable");

    releaseSnapshot();
    releaseReplay();
    await vi.advanceTimersByTimeAsync(1_000);
    expect([live.state, starting.state, replaying.state]).toEqual(["closed", "closed", "closed"]);
    expect(startingSink.messages).toEqual([]);
    expect(replayingSink.messages).toEqual([]);
    expect(manager.stats()).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("serves a new subscription from a fresh, healthy feed after a fatal failure", async () => {
    const { sub } = await liveAtTwo();
    failFeedFetchesWith(() => new SimulatorStateError("INVALID_RECORD", "malformed ball"));
    await commitAndNotify(1);
    await expect(sub.closed).resolves.toBe("unavailable");
    store.beforeDeliveries = null;

    const sink = new FakeSink();
    const fresh = manager.subscribe({ matchId: "demo", since: null, sink });
    await flush();
    expect(sink.messages[0]).toMatchObject({ type: "ready", lastSeq: 3 });
    await commitAndNotify(2);
    expect(sink.balls()).toEqual([4, 5]);
    expect(fresh.state).toBe("live");
    expect(manager.stats()).toEqual([{ matchId: "demo", lastFetchedSeq: 5, subscribers: 1, fetching: false }]);
  });

  it.each([
    ["a DATABASE_ERROR", () => failFeedFetchesWith(() => new SimulatorRepositoryError("DATABASE_ERROR", "down"))],
    ["a sequence gap", () => store.hidden.add(4)],
  ])("stop() during the retry backoff of %s still ends with 'shutdown'", async (_label, induce) => {
    const { sink, sub } = await liveAtTwo();
    induce();
    await commitAndNotify(3);
    expect(logs.some((l) => l.includes("retrying in"))).toBe(true);
    await manager.stop();
    await expect(sub.closed).resolves.toBe("shutdown");
    expect(sink.closedWith).toBe("shutdown");
    expect(logs.some((l) => FATAL_LOG.test(l))).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("complete replay: no replay size limit, no snapshot fallback", () => {
  const readyOf = (sink: FakeSink) => sink.messages.find((m) => m.type === "ready");

  it("replays exactly 1000 balls", async () => {
    setUp({ maxQueuedMessages: 5_000 });
    store.commit(1_000);
    const sink = new FakeSink();
    const sub = manager.subscribe({ matchId: "demo", since: 0, sink });
    await flush();
    expect(sink.balls()).toEqual(range(1, 1_000));
    expect(sink.messages.at(-1)).toEqual({ type: "resumed", matchId: "demo", requestedSince: 0, replayedThroughSeq: 1_000 });
    expect(readyOf(sink)).toBeUndefined();
    expect(store.deliveryCalls.slice(0, 2)).toEqual([{ after: 0, limit: 500 }, { after: 500, limit: 500 }]);
    expect(sub.state).toBe("live");
  });

  it("replays every ball beyond the previous 1000-ball threshold, in pages of at most 500, without a snapshot", async () => {
    store.commit(1_250);
    const sink = new FakeSink();
    const sub = manager.subscribe({ matchId: "demo", since: 0, sink });
    await flush();
    expect(sink.types().filter((t) => t === "ready")).toHaveLength(0);
    expect(sink.balls()).toEqual(range(1, 1_250));
    expect(sink.messages.at(-1)).toEqual({ type: "resumed", matchId: "demo", requestedSince: 0, replayedThroughSeq: 1_250 });
    expect(store.deliveryCalls.every((call) => call.limit <= 500)).toBe(true);
    expect(sub.state).toBe("live");
    expect(sink.closedWith).toBeNull();

    await commitAndNotify(2);
    expect(sink.balls().slice(-2)).toEqual([1_251, 1_252]);
  });

  it("paces a long replay to a slow client through the bounded queue, losing and repeating nothing", async () => {
    setUp({ maxQueuedMessages: 8 });
    store.commit(1_200);
    const sink = new FakeSink({ delayMs: 1 });
    const sub = manager.subscribe({ matchId: "demo", since: 100, sink });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(sink.balls()).toEqual(range(101, 1_200));
    expect(sink.messages.at(-1)).toMatchObject({ type: "resumed", requestedSince: 100, replayedThroughSeq: 1_200 });
    expect(sub.state).toBe("live");
  });

  it("delivers live balls committed during a long replay after resumed, without gaps or duplicates", async () => {
    store.commit(1_100);
    manager.subscribe({ matchId: "demo", since: null, sink: new FakeSink() }); // keeps the feed positioned
    await flush();

    store.afterSnapshot = () => {
      store.afterSnapshot = null;
      // Committed right after the snapshot was read (H = 1100): fetched by the feed and buffered.
      store.commit(5);
      manager.onNotification({ matchId: "demo", seq: store.visible });
    };
    const sink = new FakeSink();
    const sub = manager.subscribe({ matchId: "demo", since: 50, sink });
    await flush();
    await commitAndNotify(3);

    expect(sink.types().filter((t) => t === "ready")).toHaveLength(0);
    expect(sink.balls()).toEqual(range(51, 1_108)); // the replay (51..1100), then the buffered and live balls
    const resumedAt = sink.messages.findIndex((m) => m.type === "resumed");
    expect(sink.messages[resumedAt]).toMatchObject({ requestedSince: 50, replayedThroughSeq: 1_100 });
    expect(sink.messages.slice(resumedAt + 1).map((m) => m.seq)).toEqual(range(1_101, 1_108));
    expect(sub.state).toBe("live");
  });

  it("still closes a cursor ahead of the history with invalid_cursor", async () => {
    store.commit(1_200);
    const sub = manager.subscribe({ matchId: "demo", since: 1_201, sink: new FakeSink() });
    await expect(sub.closed).resolves.toBe("invalid_cursor");
  });

  it.each([0, -1, 1.5])("rejects maxRecoveryBacklog = %s", (value) => {
    expect(() => createFeedManager({ store: new FakeStore(), limits: { maxRecoveryBacklog: value } })).toThrow(RangeError);
  });
});

describe("a live subscriber's recovery backlog stays bounded (slow-consumer protection)", () => {
  const LIMITS = { maxRecoveryBacklog: 50, maxQueuedMessages: 4, maxBufferedEvents: 5 };

  it("closes a live subscriber that falls more than maxRecoveryBacklog behind, instead of catching it up without end", async () => {
    setUp(LIMITS);
    manager.subscribe({ matchId: "demo", since: null, sink: new FakeSink() }); // keeps the feed fetching
    const slow = new FakeSink({ delayMs: 100 }); // 10 balls/s while the match produces 50/s
    const sub = manager.subscribe({ matchId: "demo", since: null, sink: slow });
    await flush();

    for (let i = 0; i < 400 && slow.closedWith === null; i += 1) {
      await commitAndNotify(1);
      await vi.advanceTimersByTimeAsync(20);
    }
    expect(slow.closedWith).toBe("slow_consumer");
    await expect(sub.closed).resolves.toBe("slow_consumer");
    expect(slow.balls()).toEqual(range(1, slow.balls().length)); // in order, nothing skipped
    // No recovery read ever started further behind than the limit (plus the balls the feed had not fetched yet).
    expect(Math.max(...store.readBacklogs)).toBeLessThanOrEqual(LIMITS.maxRecoveryBacklog + 2);
    expect(logs.some((line) => line.includes("balls behind the feed; closing it as a slow consumer"))).toBe(true);

    // Its reconnect replays everything it missed, under read admission: no snapshot fallback.
    const cursor = slow.balls().at(-1) ?? 0;
    const reconnect = new FakeSink();
    manager.subscribe({ matchId: "demo", since: cursor, sink: reconnect });
    await flush();
    expect(reconnect.types().filter((t) => t === "ready")).toHaveLength(0);
    expect(reconnect.balls()).toEqual(range(cursor + 1, store.visible));
    expect(reconnect.messages.at(-1)).toMatchObject({ type: "resumed", requestedSince: cursor, replayedThroughSeq: store.visible });
  });

  it("still recovers a consumer whose backlog stays within the limit, losing nothing", async () => {
    setUp(LIMITS);
    manager.subscribe({ matchId: "demo", since: null, sink: new FakeSink() });
    const slow = new FakeSink({ delayMs: 100 });
    const sub = manager.subscribe({ matchId: "demo", since: null, sink: slow });
    await flush();

    await commitAndNotify(40); // overflows its queue and buffer: recovered from PostgreSQL
    await vi.advanceTimersByTimeAsync(10_000);
    expect(slow.closedWith).toBeNull();
    expect(slow.balls()).toEqual(range(1, 40));
    expect(sub.state).toBe("live");
    await commitAndNotify(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(slow.balls().at(-1)).toBe(41);
  });

  it("does not limit a reconnect's own replay, even far beyond maxRecoveryBacklog", async () => {
    setUp({ ...LIMITS, maxQueuedMessages: 256 });
    store.commit(500);
    const sink = new FakeSink();
    manager.subscribe({ matchId: "demo", since: 0, sink });
    await flush();
    expect(sink.balls()).toEqual(range(1, 500));
    expect(sink.closedWith).toBeNull();
  });
});

describe("read admission: bounded, FIFO snapshot and replay-page reads (M2, shared budget since M3)", () => {
  /** Holds every replay read (after < below) until released, in arrival order. */
  function holdReplayReads(below: number) {
    const held: { after: number; release: () => void }[] = [];
    store.beforeDeliveries = (after) =>
      after < below ? new Promise<void>((resolve) => held.push({ after, release: resolve })) : undefined;
    return held;
  }

  /** Releases held reads one at a time, oldest first, until none is left; checks the limits at every step. */
  async function releaseAll(held: { release: () => void }[], limits = { active: 8, waiting: 64 }) {
    for (let guard = 0; guard < 1_000 && held.length > 0; guard += 1) {
      held.shift()!.release();
      await flush();
      // Every replay read in flight is held here until released.
      expect(held.length).toBeLessThanOrEqual(limits.active);
      expect(manager.readStats().active).toBeLessThanOrEqual(limits.active);
      expect(manager.readStats().waiting).toBeLessThanOrEqual(limits.waiting);
    }
  }

  const replayReads = (below: number) => store.deliveryCalls.filter((call) => call.after < below).map((call) => call.after);

  it("never runs more than 8 reads at once, never queues more than 64, and turns away the rest with replay_busy", async () => {
    store.commit(200);
    const held = holdReplayReads(200);
    const sinks = range(0, 99).map(() => new FakeSink());
    sinks.forEach((sink, i) => manager.subscribe({ matchId: "demo", since: i, sink }));
    await flush();

    // Snapshots take permits too: 8 run, 64 wait, and the last 28 arrivals are turned away.
    const busy = sinks.filter((sink) => sink.closedWith === "replay_busy");
    expect(busy).toEqual(sinks.slice(72));
    expect(busy.every((sink) => sink.messages.length === 0)).toBe(true);
    // Every admitted snapshot is done; 8 replay pages run (held) and 64 wait.
    expect(manager.readStats()).toEqual({ active: 8, waiting: 64 });
    expect(held).toHaveLength(8);
    expect(store.maxActiveDeliveryCalls).toBe(8);

    await releaseAll(held);
    expect(manager.readStats()).toEqual({ active: 0, waiting: 0 });
    sinks.slice(0, 72).forEach((sink, i) => {
      expect(sink.balls()).toEqual(range(i + 1, 200));
      expect(sink.messages.at(-1)).toMatchObject({ type: "resumed", requestedSince: i, replayedThroughSeq: 200 });
    });
    expect(logs.filter((line) => line.includes("too many database reads waiting"))).toHaveLength(28);
  });

  it("grants slots in arrival order (FIFO)", async () => {
    setUp({ maxConcurrentReads: 1 });
    store.commit(20);
    const held = holdReplayReads(20);
    for (const since of [3, 0, 7, 1]) manager.subscribe({ matchId: "demo", since, sink: new FakeSink() });
    await flush();
    expect(manager.readStats()).toEqual({ active: 1, waiting: 3 });
    await releaseAll(held, { active: 1, waiting: 64 });
    expect(replayReads(20)).toEqual([3, 0, 7, 1]);
  });

  it("holds a slot per page: a long replay queues behind waiting ones for its next page", async () => {
    setUp({ maxConcurrentReads: 1, maxQueuedMessages: 5_000 });
    store.commit(600);
    const held = holdReplayReads(600);
    const long = new FakeSink();
    manager.subscribe({ matchId: "demo", since: 0, sink: long }); // pages after 0 and after 500
    manager.subscribe({ matchId: "demo", since: 590, sink: new FakeSink() }); // one page
    await flush();
    await releaseAll(held, { active: 1, waiting: 64 });
    expect(replayReads(600)).toEqual([0, 590, 500]);
    expect(long.balls()).toEqual(range(1, 600));
  });

  it("does not let a client that stops reading hold a slot", async () => {
    setUp({ maxConcurrentReads: 1, maxQueuedMessages: 8 });
    store.commit(400);
    const stalled = new FakeSink("never");
    const stalledSub = manager.subscribe({ matchId: "demo", since: 0, sink: stalled });
    await flush();
    expect(stalledSub.state).toBe("starting"); // stuck sending its replay
    expect(manager.readStats()).toEqual({ active: 0, waiting: 0 });

    const other = new FakeSink();
    manager.subscribe({ matchId: "demo", since: 390, sink: other });
    await flush();
    expect(other.balls()).toEqual(range(391, 400));
  });

  it("removes a waiter whose subscriber disconnects; it never reads", async () => {
    setUp({ maxConcurrentReads: 1 });
    store.commit(20);
    const held = holdReplayReads(20);
    manager.subscribe({ matchId: "demo", since: 0, sink: new FakeSink() });
    const leaving = manager.subscribe({ matchId: "demo", since: 1, sink: new FakeSink() });
    const staying = new FakeSink();
    manager.subscribe({ matchId: "demo", since: 2, sink: staying });
    await flush();
    expect(manager.readStats()).toEqual({ active: 1, waiting: 2 });

    leaving.unsubscribe();
    expect(manager.readStats()).toEqual({ active: 1, waiting: 1 });
    await releaseAll(held, { active: 1, waiting: 64 });
    expect(replayReads(20)).toEqual([0, 2]);
    expect(staying.balls()).toEqual(range(3, 20));
    expect(manager.readStats()).toEqual({ active: 0, waiting: 0 });
  });

  it("releases the slot of a replay that fails (a corrupt ball), so the next one runs", async () => {
    setUp({ maxConcurrentReads: 1 });
    store.commit(20);
    store.corrupt.add(5);
    const failing = new FakeSink();
    const next = new FakeSink();
    manager.subscribe({ matchId: "demo", since: 0, sink: failing });
    manager.subscribe({ matchId: "demo", since: 10, sink: next });
    await flush();
    expect(failing.closedWith).toBe("unavailable");
    expect(failing.balls()).toEqual([]); // the page is checked before any of it is sent
    expect(next.balls()).toEqual(range(11, 20));
    expect(manager.readStats()).toEqual({ active: 0, waiting: 0 });
  });

  it("holds no permit during a retry backoff, and releases it when the retries run out", async () => {
    setUp({ maxConcurrentReads: 1 });
    store.commit(20);
    store.beforeDeliveries = (after) => {
      if (after === 0) throw new SimulatorRepositoryError("DATABASE_ERROR", "connection refused");
    };
    const failing = new FakeSink();
    const next = new FakeSink();
    manager.subscribe({ matchId: "demo", since: 0, sink: failing });
    manager.subscribe({ matchId: "demo", since: 10, sink: next });
    await flush();
    // The failing replay is waiting to retry, without a permit: the next replay already ran.
    expect(failing.closedWith).toBeNull();
    expect(next.balls()).toEqual(range(11, 20));
    expect(manager.readStats()).toEqual({ active: 0, waiting: 0 });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(failing.closedWith).toBe("unavailable");
    expect(store.deliveryCalls.filter((call) => call.after === 0)).toHaveLength(5); // maxSyncAttempts
    expect(manager.readStats()).toEqual({ active: 0, waiting: 0 });
  });

  it("shutdown removes every waiter at once and frees the active slots when their reads return", async () => {
    setUp({ maxConcurrentReads: 2 });
    store.commit(20);
    const held = holdReplayReads(20);
    const sinks = range(0, 5).map(() => new FakeSink());
    sinks.forEach((sink, i) => manager.subscribe({ matchId: "demo", since: i, sink }));
    await flush();
    expect(manager.readStats()).toEqual({ active: 2, waiting: 4 });

    await manager.stop();
    expect(manager.readStats()).toEqual({ active: 2, waiting: 0 }); // two reads still in flight
    expect(sinks.every((sink) => sink.closedWith === "shutdown")).toBe(true);
    held.splice(0).forEach((read) => read.release());
    await flush();
    expect(manager.readStats()).toEqual({ active: 0, waiting: 0 });
    expect(replayReads(20)).toEqual([0, 1]);
    expect(sinks.every((sink) => sink.balls().length === 0)).toBe(true);
  });

  it("needs a permit for every snapshot: a fresh connection, an empty replay and a fallback", async () => {
    setUp({ maxConcurrentReads: 1, maxReadWaiters: 0 });
    store.commit(1_100);
    const held = holdReplayReads(1_100);
    manager.subscribe({ matchId: "demo", since: 1_000, sink: new FakeSink() }); // its replay page holds the only permit
    await flush();
    const turnedAway = [new FakeSink(), new FakeSink(), new FakeSink()];
    manager.subscribe({ matchId: "demo", since: null, sink: turnedAway[0]! });
    manager.subscribe({ matchId: "demo", since: 1_100, sink: turnedAway[1]! });
    manager.subscribe({ matchId: "demo", since: 0, sink: turnedAway[2]! });
    await flush();
    expect(turnedAway.map((sink) => sink.closedWith)).toEqual(["replay_busy", "replay_busy", "replay_busy"]);
    expect(turnedAway.every((sink) => sink.messages.length === 0)).toBe(true);

    await releaseAll(held, { active: 1, waiting: 0 });
    const fresh = new FakeSink();
    const empty = new FakeSink();
    manager.subscribe({ matchId: "demo", since: null, sink: fresh });
    await flush();
    manager.subscribe({ matchId: "demo", since: 1_100, sink: empty });
    await flush();
    expect(fresh.types()).toEqual(["ready"]);
    expect(empty.types()).toEqual(["resumed"]);
  });

  it("queues a snapshot behind the reads already admitted, in arrival order", async () => {
    setUp({ maxConcurrentReads: 1 });
    store.commit(20);
    const held = holdReplayReads(20);
    manager.subscribe({ matchId: "demo", since: 0, sink: new FakeSink() }); // holds the permit
    await flush();
    const fresh = new FakeSink();
    manager.subscribe({ matchId: "demo", since: null, sink: fresh });
    await flush();
    expect(manager.readStats()).toEqual({ active: 1, waiting: 1 });
    expect(fresh.messages).toEqual([]); // waiting for a permit
    await releaseAll(held, { active: 1, waiting: 64 });
    expect(fresh.types()).toEqual(["ready"]);
    expect(fresh.messages[0]).toMatchObject({ lastSeq: 20 });
  });

  it("reports saturation exactly when a new read would be turned away", async () => {
    setUp({ maxConcurrentReads: 1, maxReadWaiters: 1 });
    store.commit(20);
    const held = holdReplayReads(20);
    expect(manager.isSaturated()).toBe(false);
    manager.subscribe({ matchId: "demo", since: 0, sink: new FakeSink() });
    await flush();
    expect(manager.isSaturated()).toBe(false); // 1 active, no one waiting
    const waiter = manager.subscribe({ matchId: "demo", since: 1, sink: new FakeSink() });
    await flush();
    expect(manager.isSaturated()).toBe(true); // 1 active, 1 waiting
    waiter.unsubscribe();
    expect(manager.isSaturated()).toBe(false);
    await releaseAll(held, { active: 1, waiting: 1 });
    expect(manager.isSaturated()).toBe(false);
  });

  it("does not use read permits for recovery reads", async () => {
    // One waiting place, so the second subscriber's own snapshot can queue.
    setUp({ maxConcurrentReads: 1, maxReadWaiters: 1, maxQueuedMessages: 2 });
    manager.subscribe({ matchId: "demo", since: null, sink: new FakeSink() });
    const recovering = new FakeSink({ delayMs: 10 });
    manager.subscribe({ matchId: "demo", since: null, sink: recovering });
    await flush();
    store.commit(1);
    manager.onNotification({ matchId: "demo", seq: 1 }); // the feed fetches ball 1
    await vi.advanceTimersByTimeAsync(100);
    // A replay whose read never returns now holds the only permit.
    let releaseReplay!: () => void;
    store.beforeDeliveries = (after) => (after === 0 ? new Promise<void>((resolve) => (releaseReplay = resolve)) : undefined);
    manager.subscribe({ matchId: "demo", since: 0, sink: new FakeSink() });
    await flush();
    expect(manager.readStats()).toEqual({ active: 1, waiting: 0 });

    await commitAndNotify(20); // overflows the recovering subscriber's queue: recovered from PostgreSQL
    await vi.advanceTimersByTimeAsync(1_000);
    expect(recovering.balls()).toEqual(range(1, 21));
    expect(recovering.closedWith).toBeNull();
    expect(manager.readStats()).toEqual({ active: 1, waiting: 0 }); // still only the stuck replay
    releaseReplay();
    await flush();
  });

  it.each([
    ["maxConcurrentReads", 0],
    ["maxConcurrentReads", 1.5],
    ["maxReadWaiters", -1],
    ["maxReadWaiters", Number.NaN],
  ] as const)("rejects %s = %s", (name, value) => {
    expect(() => createFeedManager({ store: new FakeStore(), limits: { [name]: value } })).toThrow(RangeError);
  });
});

describe("pool exhaustion and retry jitter (M3)", () => {
  const poolExhausted = () => new SimulatorRepositoryError("POOL_EXHAUSTED", "no free database connection");
  const outage = () => new SimulatorRepositoryError("DATABASE_ERROR", "connection refused");
  const loggedDelays = (what: string) =>
    logs.filter((line) => line.includes(what) && line.includes("retrying in")).map((line) => Number(/retrying in (\d+) ms/.exec(line)![1]));

  it("sheds a subscriber whose snapshot finds the pool exhausted: one attempt, closed as overloaded", async () => {
    store.commit(5);
    store.beforeSnapshot = () => {
      throw poolExhausted();
    };
    const sink = new FakeSink();
    const sub = manager.subscribe({ matchId: "demo", since: null, sink });
    await expect(sub.closed).resolves.toBe("overloaded");
    await vi.advanceTimersByTimeAsync(30_000);
    expect(store.snapshotCalls).toBe(1); // no retry amplification
    expect(sink.messages).toEqual([]);
    expect(manager.readStats()).toEqual({ active: 0, waiting: 0 });
    expect(logs.some((line) => line.includes("closing it as overloaded"))).toBe(true);
  });

  it("sheds a replay whose page read finds the pool exhausted, after one attempt", async () => {
    store.commit(20);
    store.beforeDeliveries = (after) => {
      if (after === 5) throw poolExhausted();
    };
    const sink = new FakeSink();
    const sub = manager.subscribe({ matchId: "demo", since: 5, sink });
    await expect(sub.closed).resolves.toBe("overloaded");
    await vi.advanceTimersByTimeAsync(30_000);
    expect(store.deliveryCalls.filter((call) => call.after === 5)).toHaveLength(1);
    expect(sink.balls()).toEqual([]);
    expect(manager.readStats()).toEqual({ active: 0, waiting: 0 });
  });

  it("still retries a genuine outage maxSyncAttempts times before closing as unavailable", async () => {
    store.commit(5);
    store.beforeSnapshot = () => {
      throw outage();
    };
    const sub = manager.subscribe({ matchId: "demo", since: null, sink: new FakeSink() });
    await vi.advanceTimersByTimeAsync(30_000);
    await expect(sub.closed).resolves.toBe("unavailable");
    expect(store.snapshotCalls).toBe(5);
    expect(loggedDelays("load the snapshot")).toEqual([500, 1_000, 2_000, 4_000]); // unchanged without jitter
  });

  it("keeps the feed's own fetch retrying through pool exhaustion, without closing its subscribers", async () => {
    store.commit(2);
    const sink = new FakeSink();
    const sub = manager.subscribe({ matchId: "demo", since: null, sink });
    await flush();
    let failures = 2;
    store.beforeDeliveries = (after) => {
      if (after === 2 && failures-- > 0) throw poolExhausted();
    };
    await commitAndNotify(3);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(sink.balls()).toEqual([3, 4, 5]);
    expect(sink.closedWith).toBeNull();
    expect(sub.state).toBe("live");
    expect(logs.filter((line) => line.includes("POOL_EXHAUSTED") && line.includes("fetch after seq 2"))).toHaveLength(2);
  });

  it("jitters subscriber retry delays within each backoff cap", async () => {
    setUp({}, { retryRandom: () => 0.5 });
    store.commit(5);
    let failures = 4;
    store.beforeSnapshot = () => {
      if (failures-- > 0) throw outage();
    };
    const sink = new FakeSink();
    manager.subscribe({ matchId: "demo", since: null, sink });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(loggedDelays("load the snapshot")).toEqual([250, 500, 1_000, 2_000]); // half of 500, 1000, 2000, 4000
    expect(sink.types()).toEqual(["ready"]);
  });

  it("jitters the feed's fetch retry delays within each backoff cap", async () => {
    setUp({}, { retryRandom: () => 0.25 });
    store.commit(2);
    const sink = new FakeSink();
    manager.subscribe({ matchId: "demo", since: null, sink });
    await flush();
    let failures = 2;
    store.beforeDeliveries = (after) => {
      if (after === 2 && failures-- > 0) throw outage();
    };
    await commitAndNotify(1);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(loggedDelays("fetch after seq 2")).toEqual([125, 250]); // a quarter of 500, 1000
    expect(sink.balls()).toEqual([3]);
  });

  it("never exceeds the backoff caps with random jitter, and keeps the attempt limit", async () => {
    setUp({}, { retryRandom: Math.random });
    store.commit(5);
    store.beforeSnapshot = () => {
      throw outage();
    };
    const sub = manager.subscribe({ matchId: "demo", since: null, sink: new FakeSink() });
    await vi.advanceTimersByTimeAsync(30_000);
    await expect(sub.closed).resolves.toBe("unavailable");
    const delays = loggedDelays("load the snapshot");
    expect(delays).toHaveLength(4);
    delays.forEach((delay, i) => {
      expect(delay).toBeGreaterThanOrEqual(0);
      expect(delay).toBeLessThanOrEqual(500 * 2 ** i);
    });
  });
});

describe("player names in ball events", () => {
  /** A directory over a fake Player table, counting its queries. */
  function namedDirectory(options: { fail?: boolean } = {}) {
    const queries: string[][] = [];
    const directory = createPlayerDirectory(
      {
        player: {
          findMany: async ({ where }) => {
            queries.push(where.id.in);
            if (options.fail) throw new Error("database down");
            return where.id.in.map((id) => ({ id, name: `Name of ${id}` }));
          },
        },
      },
      { log: () => {} },
    );
    return { directory, queries };
  }

  const named = (m: Record<string, unknown>) =>
    m.strikerName === `Name of ${m.strikerId}` && m.nonStrikerName === `Name of ${m.nonStrikerId}` && m.bowlerName === `Name of ${m.bowlerId}`;

  it("names striker, non-striker, bowler and the dismissed player in replayed AND live balls, with the same fields", async () => {
    const { directory } = namedDirectory();
    setUp({}, { players: directory });
    store.commit(30);
    const sink = new FakeSink();
    manager.subscribe({ matchId: "demo", since: 0, sink });
    await flush();
    await commitAndNotify(20);

    const balls = sink.messages.filter((m) => m.type === "ball") as Record<string, unknown>[];
    expect(balls.map((b) => b.seq)).toEqual(range(1, 50));
    const replayed = balls.slice(0, 30);
    const live = balls.slice(30);
    expect(replayed.every(named)).toBe(true);
    expect(live.every(named)).toBe(true);
    expect(Object.keys(live[0]!).sort()).toEqual(Object.keys(replayed[0]!).sort());
    for (const b of balls) {
      expect(b.playerOutName).toBe(b.playerOutId === null ? null : `Name of ${b.playerOutId}`);
    }
    expect(balls.some((b) => b.playerOutId !== null)).toBe(true); // the range includes a wicket
  });

  it("makes at most one lookup per page, and none once the players are known", async () => {
    const { directory, queries } = namedDirectory();
    setUp({}, { players: directory });
    store.commit(1_200); // three replay pages of 500
    const sink = new FakeSink();
    manager.subscribe({ matchId: "demo", since: 0, sink });
    await flush();
    expect(sink.balls()).toEqual(range(1, 1_200));
    expect(queries.length).toBeLessThanOrEqual(3);
    const before = queries.length;
    await commitAndNotify(5);
    expect(queries.length).toBe(before); // the same 22 demo players: already cached
  });

  it("still delivers every ball, with null names, when names cannot be loaded", async () => {
    const { directory } = namedDirectory({ fail: true });
    setUp({}, { players: directory });
    store.commit(10);
    const sink = new FakeSink();
    manager.subscribe({ matchId: "demo", since: 0, sink });
    await flush();
    await commitAndNotify(3);
    const balls = sink.messages.filter((m) => m.type === "ball") as Record<string, unknown>[];
    expect(balls.map((b) => b.seq)).toEqual(range(1, 13));
    expect(balls.every((b) => b.strikerName === null && b.bowlerName === null)).toBe(true);
    expect(sink.closedWith).toBeNull();
  });

  it("uses no names (null) without a directory, as before", async () => {
    store.commit(3);
    const sink = new FakeSink();
    manager.subscribe({ matchId: "demo", since: 0, sink });
    await flush();
    const ball = sink.messages.find((m) => m.type === "ball") as Record<string, unknown>;
    expect(ball).toMatchObject({ strikerName: null, nonStrikerName: null, bowlerName: null, playerOutName: null });
  });
});

describe("leaderboard notifications", () => {
  /** A leaderboard store whose reads are controlled by the test. */
  function leaderboardStore() {
    const reads: { resolve: (asOfSeq: number) => void; reject: (error: Error) => void }[] = [];
    let active = 0;
    let maxActive = 0;
    const leaderboard = {
      loadLeaderboard: (matchId: string) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        return new Promise<{ matchId: string; asOfSeq: number; entries: { rank: number; userId: string; name: string; points: number }[] }>(
          (resolve, reject) => {
            reads.push({
              resolve: (asOfSeq) => {
                active -= 1;
                resolve({ matchId, asOfSeq, entries: [{ rank: 1, userId: "u1", name: "Asha", points: asOfSeq }] });
              },
              reject: (error) => {
                active -= 1;
                reject(error);
              },
            });
          },
        );
      },
    };
    return { leaderboard, reads, maxActive: () => maxActive };
  }

  async function liveSubscriber(): Promise<FakeSink> {
    const sink = new FakeSink();
    manager.subscribe({ matchId: "demo", since: null, sink });
    await flush();
    return sink;
  }

  it("sends the leaderboard read after the notification to live subscribers, without moving the cursor", async () => {
    const lb = leaderboardStore();
    setUp({}, { leaderboard: lb.leaderboard });
    store.commit(6);
    const sinks = [await liveSubscriber(), await liveSubscriber()];

    manager.onLeaderboardNotification({ matchId: "demo", seq: 6 });
    await flush();
    expect(lb.reads).toHaveLength(1); // one read shared by every subscriber
    lb.reads[0]!.resolve(6);
    await flush();
    for (const sink of sinks) {
      expect(sink.messages.at(-1)).toEqual({
        type: "leaderboard",
        matchId: "demo",
        seq: 6,
        asOfSeq: 6,
        entries: [{ rank: 1, userId: "u1", name: "Asha", points: 6 }],
      });
    }

    await commitAndNotify(2);
    for (const sink of sinks) expect(sink.balls()).toEqual([7, 8]);
  });

  it("never delays ball delivery: balls flow while a leaderboard read hangs", async () => {
    const lb = leaderboardStore();
    setUp({}, { leaderboard: lb.leaderboard });
    store.commit(6);
    const sink = await liveSubscriber();

    // The ball notification and the leaderboard notification of one commit, in order.
    store.commit(1);
    manager.onNotification({ matchId: "demo", seq: 7 });
    manager.onLeaderboardNotification({ matchId: "demo", seq: 7 });
    await flush();
    await commitAndNotify(3);
    expect(sink.balls()).toEqual([7, 8, 9, 10]);
    expect(sink.types()).not.toContain("leaderboard"); // still being read

    lb.reads[0]!.resolve(10);
    await flush();
    expect(sink.types().at(-1)).toBe("leaderboard");
  });

  it("does not send it to a subscriber that is not live yet", async () => {
    const lb = leaderboardStore();
    setUp({}, { leaderboard: lb.leaderboard });
    store.commit(6);
    const live = await liveSubscriber();
    let releaseSnapshot!: () => void;
    store.beforeSnapshot = () => new Promise<void>((resolve) => (releaseSnapshot = resolve));
    const starting = new FakeSink();
    manager.subscribe({ matchId: "demo", since: null, sink: starting });
    await flush();

    manager.onLeaderboardNotification({ matchId: "demo", seq: 6 });
    await flush();
    lb.reads[0]!.resolve(6);
    await flush();
    expect(live.types().at(-1)).toBe("leaderboard");
    expect(starting.messages).toEqual([]);

    releaseSnapshot();
    await flush();
    expect(starting.types()).toEqual(["ready"]); // the protocol still starts with ready
  });

  it("reads one at a time per match and coalesces notifications that arrive during a read", async () => {
    const lb = leaderboardStore();
    setUp({}, { leaderboard: lb.leaderboard });
    store.commit(6);
    const sink = await liveSubscriber();

    manager.onLeaderboardNotification({ matchId: "demo", seq: 6 });
    await flush();
    for (const seq of [12, 18, 24]) manager.onLeaderboardNotification({ matchId: "demo", seq });
    await flush();
    expect(lb.reads).toHaveLength(1);
    lb.reads[0]!.resolve(6);
    await flush();
    expect(lb.reads).toHaveLength(2); // one more read for the three coalesced notifications
    lb.reads[1]!.resolve(24);
    await flush();
    expect(lb.maxActive()).toBe(1);
    expect(sink.messages.filter((m) => m.type === "leaderboard").map((m) => m.seq)).toEqual([6, 24]);
  });

  it("never sends a leaderboard older than the last one it sent", async () => {
    const lb = leaderboardStore();
    setUp({}, { leaderboard: lb.leaderboard });
    store.commit(6);
    const sink = await liveSubscriber();
    manager.onLeaderboardNotification({ matchId: "demo", seq: 6 });
    await flush();
    manager.onLeaderboardNotification({ matchId: "demo", seq: 12 });
    lb.reads[0]!.resolve(12);
    await flush();
    lb.reads[1]!.resolve(11); // impossible with serialized reads, guarded anyway
    await flush();
    expect(sink.messages.filter((m) => m.type === "leaderboard").map((m) => m.asOfSeq)).toEqual([12]);
  });

  it("logs a failed read, sends nothing, and keeps working", async () => {
    const lb = leaderboardStore();
    const errors: string[] = [];
    setUp({}, { leaderboard: lb.leaderboard, logError: (line) => errors.push(line) });
    store.commit(6);
    const sink = await liveSubscriber();

    manager.onLeaderboardNotification({ matchId: "demo", seq: 6 });
    await flush();
    lb.reads[0]!.reject(new Error("database down"));
    await flush();
    expect(sink.types()).not.toContain("leaderboard");
    expect(errors.join("\n")).toMatch(/leaderboard of demo after seq 6 could not be read/);
    expect(sink.closedWith).toBeNull(); // the subscriber is unaffected

    manager.onLeaderboardNotification({ matchId: "demo", seq: 12 });
    await flush();
    lb.reads[1]!.resolve(12);
    await flush();
    expect(sink.types().at(-1)).toBe("leaderboard");
  });

  it("ignores notifications without a leaderboard store or without live subscribers", async () => {
    store.commit(6);
    const sink = await liveSubscriber();
    expect(() => manager.onLeaderboardNotification({ matchId: "demo", seq: 6 })).not.toThrow();
    await flush();
    expect(sink.types()).toEqual(["ready"]);

    const lb = leaderboardStore();
    setUp({}, { leaderboard: lb.leaderboard });
    manager.onLeaderboardNotification({ matchId: "demo", seq: 6 });
    manager.onLeaderboardNotification({ matchId: "ghost", seq: 6 });
    await flush();
    expect(lb.reads).toHaveLength(0);
  });
});

describe("chat notifications", () => {
  const chat = (seq: number, matchId = "demo") => ({
    id: `m${seq}`,
    matchId,
    seq,
    text: `message ${seq}`,
    createdAt: "2026-12-28T09:00:00.000Z",
    user: { id: "u1", name: "Asha" },
  });

  it("sends committed chat messages to live subscribers at once, without a database read or moving the ball cursor", async () => {
    store.commit(6);
    const sinks = [new FakeSink(), new FakeSink()];
    const subs = sinks.map((sink) => manager.subscribe({ matchId: "demo", since: null, sink }));
    await flush();
    const reads = store.deliveryCalls.length + store.snapshotCalls;

    manager.onChatNotification(chat(1));
    manager.onChatNotification(chat(2));
    await flush();
    for (const sink of sinks) {
      expect(sink.messages.filter((m) => m.type === "chat")).toEqual([
        { type: "chat", matchId: "demo", message: chat(1) },
        { type: "chat", matchId: "demo", message: chat(2) },
      ]);
    }
    expect(store.deliveryCalls.length + store.snapshotCalls).toBe(reads);
    for (const sub of subs) expect(sub.lastSentSeq).toBe(6);

    await commitAndNotify(2);
    for (const sink of sinks) expect(sink.balls()).toEqual([7, 8]);
  });

  it("does not send chat to a subscriber that is not live yet (the protocol starts with ready)", async () => {
    store.commit(6);
    let release!: () => void;
    store.beforeSnapshot = () => new Promise<void>((resolve) => (release = resolve));
    const sink = new FakeSink();
    manager.subscribe({ matchId: "demo", since: null, sink });
    await flush();
    manager.onChatNotification(chat(1));
    release();
    await flush();
    expect(sink.types()).toEqual(["ready"]);
  });

  it("ignores chat for matches without a feed, and invalid messages", async () => {
    store.commit(6);
    const sink = new FakeSink();
    manager.subscribe({ matchId: "demo", since: null, sink });
    await flush();
    manager.onChatNotification(chat(1, "other"));
    manager.onChatNotification({ ...chat(2), seq: 0 });
    await flush();
    expect(sink.types()).toEqual(["ready"]);
  });

  it("a burst of chat never delays or reorders ball delivery", async () => {
    store.commit(6);
    const sink = new FakeSink();
    manager.subscribe({ matchId: "demo", since: null, sink });
    await flush();
    for (let seq = 1; seq <= 30; seq += 1) manager.onChatNotification(chat(seq));
    await commitAndNotify(3);
    for (let seq = 31; seq <= 60; seq += 1) manager.onChatNotification(chat(seq));
    await commitAndNotify(3);
    expect(sink.balls()).toEqual([7, 8, 9, 10, 11, 12]);
    expect(sink.closedWith).toBeNull();
  });
});

describe("commentary notifications", () => {
  const line = (ballSeq: number, matchId = "demo") => ({ matchId, ballSeq, text: `What a ball, number ${ballSeq}` });

  it("sends commentary lines to live subscribers without a database read or moving the ball cursor", async () => {
    store.commit(6);
    const sink = new FakeSink();
    const sub = manager.subscribe({ matchId: "demo", since: null, sink });
    await flush();
    const reads = store.deliveryCalls.length + store.snapshotCalls;

    manager.onCommentaryNotification(line(5));
    manager.onCommentaryNotification(line(6));
    await flush();
    expect(sink.messages.filter((m) => m.type === "commentary")).toEqual([
      { type: "commentary", ...line(5) },
      { type: "commentary", ...line(6) },
    ]);
    expect(store.deliveryCalls.length + store.snapshotCalls).toBe(reads);
    expect(sub.lastSentSeq).toBe(6);

    await commitAndNotify(2);
    expect(sink.balls()).toEqual([7, 8]);
  });

  it("ignores commentary for matches without a feed, and invalid lines", async () => {
    store.commit(6);
    const sink = new FakeSink();
    manager.subscribe({ matchId: "demo", since: null, sink });
    await flush();
    manager.onCommentaryNotification(line(1, "other"));
    manager.onCommentaryNotification({ ...line(2), ballSeq: 0 });
    manager.onCommentaryNotification({ ...line(3), text: "" });
    await flush();
    expect(sink.types()).toEqual(["ready"]);
  });

  it("a burst of commentary never delays or reorders ball delivery", async () => {
    store.commit(6);
    const sink = new FakeSink();
    manager.subscribe({ matchId: "demo", since: null, sink });
    await flush();
    for (let seq = 1; seq <= 30; seq += 1) manager.onCommentaryNotification(line(seq));
    await commitAndNotify(3);
    expect(sink.balls()).toEqual([7, 8, 9]);
    expect(sink.closedWith).toBeNull();
  });
});
