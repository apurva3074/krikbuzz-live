import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { toBallCreateData } from "../../src/modules/simulator/simulator.mappers.js";
import {
  BALL_NOTIFICATION_CHANNEL,
  createSimulatorRepository,
  type SimulatorDatabase,
  type SimulatorTransactionClient,
} from "../../src/modules/simulator/simulator.repository.js";
import { prisma, resetDatabase } from "../support/db.js";
import { directTestUrl } from "../support/direct-test-url.js";
import { simulateMatch } from "../support/simulated-match.js";

/**
 * Transactional NOTIFY from persistDelivery, observed by a real LISTEN
 * client on the dedicated TEST database (guarded).
 *
 * Absence is never asserted by waiting "long enough". After the operation
 * under test, a marker notification is committed on the same channel from
 * another connection; PostgreSQL delivers notifications in commit order, so
 * once the marker arrives, any notification the operation could have
 * produced would already have arrived.
 */
vi.setConfig({ testTimeout: 60_000 });

const WAIT_MS = 15_000;
const repo = createSimulatorRepository(prisma);

interface Received {
  channel: string;
  payload: string;
}

let listener: pg.Client;
const received: Received[] = [];
const waiters = new Set<{ match: (n: Received) => boolean; resolve: (n: Received) => void }>();

/** Resolves with the first notification (already received or future) matching `match`. */
function waitForNotification(match: (n: Received) => boolean, what: string): Promise<Received> {
  const existing = received.find(match);
  if (existing) return Promise.resolve(existing);
  return new Promise((resolve, reject) => {
    const waiter = {
      match,
      resolve: (n: Received) => {
        clearTimeout(timer);
        waiters.delete(waiter);
        resolve(n);
      },
    };
    const timer = setTimeout(() => {
      waiters.delete(waiter);
      reject(new Error(`no notification for ${what} within ${WAIT_MS} ms`));
    }, WAIT_MS);
    waiters.add(waiter);
  });
}

/** Commits a marker notification and waits until the listener has received it. */
async function sync(): Promise<void> {
  const marker = `marker:${randomUUID()}`;
  await prisma.$queryRaw`SELECT 1 AS notified FROM pg_notify('krikbuzz_ball', ${marker})`;
  await waitForNotification((n) => n.payload === marker, "the marker");
}

const ballNotifications = (matchId: string) =>
  received.filter((n) => !n.payload.startsWith("marker:")).filter((n) => JSON.parse(n.payload).matchId === matchId);

const match = (matchId: string) => simulateMatch({ matchId, seed: 21, deliveries: 3 });
const persistArgs = (m: ReturnType<typeof match>, seq: number) => ({
  matchId: m.deliveries[0]!.matchId,
  expectedLastSeq: seq - 1,
  delivery: m.deliveries[seq - 1]!,
  nextState: m.before[seq]!,
});

/**
 * The shared client, except that `afterNotify` runs inside the transaction
 * right after persistDelivery's notify query (to hold the transaction open
 * or to force a rollback).
 */
function interceptNotify(afterNotify: () => Promise<void>): SimulatorDatabase {
  return {
    match: prisma.match,
    matchState: prisma.matchState,
    ball: prisma.ball,
    $queryRaw: (query, ...values) => prisma.$queryRaw(query, ...values),
    $transaction: (fn, options) =>
      prisma.$transaction(async (tx) => {
        const wrapped: SimulatorTransactionClient = {
          matchState: {
            updateMany: (args) => tx.matchState.updateMany(args),
            findUnique: (args) => tx.matchState.findUnique(args),
          },
          match: { findUnique: (args) => tx.match.findUnique(args) },
          ball: {
            create: (args) => tx.ball.create(args),
            findMany: (args) => tx.ball.findMany(args),
            findFirst: (args) => tx.ball.findFirst(args),
          },
          $executeRawUnsafe: (query) => tx.$executeRawUnsafe(query),
          $queryRaw: async (query, ...values) => {
            const result = await tx.$queryRaw(query, ...values);
            await afterNotify();
            return result as never;
          },
        };
        return fn(wrapped);
      }, options),
  };
}

beforeAll(async () => {
  listener = new pg.Client({ connectionString: directTestUrl(), application_name: "krikbuzz-notify-test-listener" });
  listener.on("error", () => {});
  listener.on("notification", (msg) => {
    const n: Received = { channel: msg.channel, payload: msg.payload ?? "" };
    received.push(n);
    for (const waiter of [...waiters]) if (waiter.match(n)) waiter.resolve(n);
  });
  await listener.connect();
  await listener.query(`LISTEN ${BALL_NOTIFICATION_CHANNEL}`);
});

beforeEach(async () => {
  await resetDatabase();
  await sync(); // the listener is live and caught up
  received.length = 0;
});

afterEach(() => {
  waiters.clear();
});

afterAll(async () => {
  await listener.query(`UNLISTEN ${BALL_NOTIFICATION_CHANNEL}`).catch(() => {});
  await listener.end();
  await resetDatabase();
  await prisma.$disconnect();
});

describe("persistDelivery notifications", () => {
  it("delivers exactly one notification after commit, with the match id and seq", async () => {
    const m = match("notify-a");
    await repo.createMatchWithState({ matchId: "notify-a", name: "A" });
    await repo.persistDelivery(persistArgs(m, 1));

    const n = await waitForNotification((x) => x.payload !== "" && !x.payload.startsWith("marker:"), "ball 1");
    expect(n.channel).toBe(BALL_NOTIFICATION_CHANNEL);
    expect(JSON.parse(n.payload)).toEqual({ matchId: "notify-a", seq: 1 });
    await sync();
    expect(ballNotifications("notify-a")).toHaveLength(1);
  });

  it("is not delivered while the transaction is still open, only after it commits", async () => {
    const m = match("notify-a");
    await repo.createMatchWithState({ matchId: "notify-a", name: "A" });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let notifyRan!: () => void;
    const notified = new Promise<void>((resolve) => {
      notifyRan = resolve;
    });
    const held = createSimulatorRepository(
      interceptNotify(async () => {
        notifyRan();
        await gate; // keep the transaction open after pg_notify
      }),
    );

    const persisting = held.persistDelivery(persistArgs(m, 1));
    await notified;
    await sync(); // a marker committed while the transaction is open arrives first
    expect(ballNotifications("notify-a")).toEqual([]);

    release();
    await persisting;
    await waitForNotification((x) => x.payload === JSON.stringify({ matchId: "notify-a", seq: 1 }), "ball 1 after commit");
    expect(ballNotifications("notify-a")).toHaveLength(1);
  });

  it("delivers nothing when the transaction rolls back after the notify", async () => {
    const m = match("notify-a");
    await repo.createMatchWithState({ matchId: "notify-a", name: "A" });
    const failing = createSimulatorRepository(
      interceptNotify(async () => {
        throw new Error("forced failure after pg_notify");
      }),
    );

    await expect(failing.persistDelivery(persistArgs(m, 1))).rejects.toMatchObject({ code: "DATABASE_ERROR" });
    await sync();
    expect(ballNotifications("notify-a")).toEqual([]);
    expect(await prisma.ball.count()).toBe(0);
    expect((await prisma.matchState.findUniqueOrThrow({ where: { matchId: "notify-a" } })).lastSeq).toBe(0);
  });

  it("delivers nothing on a stale-state (compare-and-update) failure", async () => {
    const m = match("notify-a");
    await repo.createMatchWithState({ matchId: "notify-a", name: "A" });
    await repo.persistDelivery(persistArgs(m, 1));
    await sync();
    received.length = 0;

    // Seq 1 again, from the stale lastSeq 0.
    await expect(repo.persistDelivery(persistArgs(m, 1))).rejects.toMatchObject({ code: "STALE_STATE" });
    await sync();
    expect(ballNotifications("notify-a")).toEqual([]);
  });

  it("delivers nothing on a duplicate-seq failure", async () => {
    const m = match("notify-a");
    await repo.createMatchWithState({ matchId: "notify-a", name: "A" });
    // A ball at seq 1 that MatchState (lastSeq 0) does not account for.
    await prisma.ball.create({ data: toBallCreateData(m.deliveries[0]!) });

    await expect(repo.persistDelivery(persistArgs(m, 1))).rejects.toMatchObject({ code: "DUPLICATE_SEQUENCE" });
    await sync();
    expect(ballNotifications("notify-a")).toEqual([]);
  });

  it("distinguishes notifications of different matches by their payload", async () => {
    const a = match("notify-a");
    const b = match("notify-b");
    await repo.createMatchWithState({ matchId: "notify-a", name: "A" });
    await repo.createMatchWithState({ matchId: "notify-b", name: "B" });
    await repo.persistDelivery(persistArgs(a, 1));
    await repo.persistDelivery(persistArgs(b, 1));
    await repo.persistDelivery(persistArgs(a, 2));
    await sync();

    expect(ballNotifications("notify-a").map((n) => JSON.parse(n.payload))).toEqual([
      { matchId: "notify-a", seq: 1 },
      { matchId: "notify-a", seq: 2 },
    ]);
    expect(ballNotifications("notify-b").map((n) => JSON.parse(n.payload))).toEqual([{ matchId: "notify-b", seq: 1 }]);
  });
});
