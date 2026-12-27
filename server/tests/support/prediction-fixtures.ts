/**
 * Fixtures for prediction integration tests (TEST database only: every
 * caller runs behind the integration project's guard and resetDatabase()).
 *
 * A match is a simulated demo match (real generator, engine and innings
 * transitions). seedMatch(count) writes it as it stood after `count`
 * deliveries (Match LIVE, MatchState, Ball rows) directly; persist(seq)
 * then bowls the next ones through the REAL persistDelivery transaction, so
 * settlement and locking are exercised exactly as in production.
 */
import { randomUUID } from "node:crypto";
import { signAccessToken } from "../../src/lib/jwt.js";
import { endsOver } from "../../src/modules/predictions/predictions.settlement.js";
import type { Delivery, InningsState } from "../../src/modules/scoring/scoring.types.js";
import { DEMO_INNINGS_CONFIG } from "../../src/modules/simulator/simulator.config.js";
import { toBallCreateData, toMatchStateUpdateData } from "../../src/modules/simulator/simulator.mappers.js";
import { createSimulatorRepository, type SimulatorDatabase } from "../../src/modules/simulator/simulator.repository.js";
import { prisma } from "./db.js";
import { type SimulatedMatch, simulateMatch } from "./simulated-match.js";

export interface MatchFixture {
  matchId: string;
  match: SimulatedMatch;
  /** State the delivery at `count` is played from (after `count` deliveries). */
  stateAfter(count: number): InningsState;
  delivery(seq: number): Delivery;
  /** Writes the match as it stood after `count` deliveries. */
  seed(count: number): Promise<void>;
  /** Persists delivery `seq` through persistDelivery (on `db`, default the test client). */
  persist(seq: number, db?: SimulatorDatabase): Promise<void>;
  /** Persists deliveries from..to inclusive, one transaction each. */
  persistRange(from: number, to: number): Promise<void>;
  /** Seqs of the deliveries of loop/innings/over, ascending. */
  overSeqs(loopNo: number, innings: number, over: number): number[];
  /** Runs (extras included) of loop/innings/over, from the simulated deliveries. */
  overRuns(loopNo: number, innings: number, over: number): number;
}

export function matchFixture(options: { matchId?: string; seed?: number; innings?: number; deliveries?: number } = {}): MatchFixture {
  const matchId = options.matchId ?? "pred-1";
  const match = simulateMatch({ matchId, seed: options.seed ?? 7, innings: options.innings ?? 1, deliveries: options.deliveries });
  const stateAfter = (count: number) => (count < match.deliveries.length ? match.before[count]! : match.current);
  const delivery = (seq: number) => match.deliveries[seq - 1]!;
  const repo = createSimulatorRepository(prisma);
  const persistArgs = (seq: number) => ({ matchId, expectedLastSeq: seq - 1, delivery: delivery(seq), nextState: stateAfter(seq) });
  const inOver = (loopNo: number, innings: number, over: number) =>
    match.deliveries.filter((d) => d.loopNo === loopNo && d.innings === innings && d.over === over);

  return {
    matchId,
    match,
    stateAfter,
    delivery,
    async seed(count) {
      await prisma.match.create({
        data: {
          id: matchId,
          name: "Prediction test match",
          status: "LIVE",
          state: { create: toMatchStateUpdateData(stateAfter(count), DEMO_INNINGS_CONFIG) },
        },
      });
      const balls = match.deliveries.slice(0, count).map(toBallCreateData);
      if (balls.length > 0) await prisma.ball.createMany({ data: balls });
    },
    async persist(seq, db) {
      await (db === undefined ? repo : createSimulatorRepository(db)).persistDelivery(persistArgs(seq));
    },
    async persistRange(from, to) {
      for (let seq = from; seq <= to; seq += 1) await repo.persistDelivery(persistArgs(seq));
    },
    overSeqs: (loopNo, innings, over) => inOver(loopNo, innings, over).map((d) => d.seq),
    overRuns: (loopNo, innings, over) =>
      inOver(loopNo, innings, over).reduce((sum, d) => sum + toBallCreateData(d).totalRuns, 0),
  };
}

/** The index (0-based count) of the first delivery of the first over that ends with six legal balls. */
export function firstFullOverEnd(match: SimulatedMatch): number {
  return match.deliveries.findIndex((d) => endsOver(toBallCreateData(d)));
}

export interface TestUser {
  id: string;
  name: string;
  email: string;
  token: string;
  auth: string;
}

/** A user row (not usable for password login) and a valid Bearer token for it. */
export async function createUser(name: string): Promise<TestUser> {
  const email = `${name.toLowerCase().replace(/\W+/g, ".")}.${randomUUID().slice(0, 8)}@example.com`;
  const user = await prisma.user.create({ data: { name, email, passwordHash: "not-a-real-hash" }, select: { id: true } });
  const token = signAccessToken(user.id);
  return { id: user.id, name, email, token, auth: `Bearer ${token}` };
}

/**
 * Waits until some backend of this database is waiting for a lock (as a
 * blocked FOR UPDATE or UPDATE does), polling pg_stat_activity. Throws after
 * `timeoutMs`.
 */
export async function waitForLockWaiter(timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const [row] = await prisma.$queryRaw<[{ waiting: number }]>`
      SELECT count(*)::int AS "waiting"
      FROM pg_stat_activity
      WHERE datname = current_database() AND wait_event_type = 'Lock' AND pid <> pg_backend_pid()`;
    if (row.waiting > 0) return;
    if (Date.now() > deadline) throw new Error("no backend started waiting for a lock");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** A promise with its resolver, for holding a transaction open. */
export function gate(): { promise: Promise<void>; open: () => void } {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => (open = resolve));
  return { promise, open };
}

/** Tracks whether a promise has settled yet. */
export function track<T>(promise: Promise<T>): { promise: Promise<T>; settled: () => boolean } {
  let done = false;
  const tracked = promise.finally(() => {
    done = true;
  });
  return { promise: tracked, settled: () => done };
}

export async function predictionRows(matchId: string) {
  return prisma.prediction.findMany({ where: { matchId }, orderBy: [{ loopNo: "asc" }, { innings: "asc" }, { over: "asc" }, { userId: "asc" }] });
}
