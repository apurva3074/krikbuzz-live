/**
 * PostgreSQL access for predictions, through an injected Prisma client (the
 * main pool in the app).
 *
 * CONCURRENCY (the reason this module exists)
 *
 * persistDelivery (simulator.repository.ts) starts every ball's transaction
 * with a compare-and-update of the match's MatchState row, which holds that
 * row's lock until the ball (and its prediction settlement) commits.
 * submitPrediction runs in a READ COMMITTED transaction that FIRST locks the
 * same row with SELECT ... FOR UPDATE, and only then reads the current loop,
 * innings and the last started over, checks eligibility and inserts. So:
 *
 * - a submission that locks first is committed before the ball can update
 *   the row: the ball then sees (and later settles) the prediction;
 * - a ball that locks first makes the submission wait until it commits; the
 *   submission's FOR UPDATE then returns the committed row, and its later
 *   statements see the committed ball (READ COMMITTED takes a fresh snapshot
 *   per statement), so the over counts as started: 409 OVER_STARTED.
 *
 * Both transactions take the MatchState lock as their first lock, so they
 * cannot deadlock. Two submissions of one user for one over are serialized by
 * the same lock; the second meets the unique key (userId, matchId, loopNo,
 * innings, over) and inserts nothing (ON CONFLICT DO NOTHING → 409). The
 * unique key also protects against any path that skips the lock.
 */
import { randomUUID } from "node:crypto";
import { Prisma } from "../../generated/prisma/client.js";
import type { PredictionBucket, PredictionStatus } from "../../generated/prisma/enums.js";
import { type Eligibility, predictionEligibility } from "./predictions.eligibility.js";
import { type ApiBucket, toApiBucket, toDbBucket } from "./predictions.scoring.js";

export interface PredictionTransactionClient {
  /** Tagged-template raw query: interpolated values are bind parameters. */
  $queryRaw<T = unknown>(query: TemplateStringsArray, ...values: unknown[]): Promise<T>;
}

export interface PredictionDatabase extends PredictionTransactionClient {
  $transaction<R>(
    fn: (tx: PredictionTransactionClient) => Promise<R>,
    options: { isolationLevel: Prisma.TransactionIsolationLevel; maxWait: number; timeout: number },
  ): Promise<R>;
}

/** A prediction as the API returns it. */
export interface PredictionView {
  id: string;
  matchId: string;
  loopNo: number;
  innings: number;
  over: number;
  bucket: ApiBucket;
  status: PredictionStatus;
  points: number;
  actualRuns: number | null;
  createdAt: Date;
  settledAt: Date | null;
}

export interface LeaderboardEntry {
  rank: number;
  userId: string;
  name: string;
  points: number;
}

export interface Leaderboard {
  matchId: string;
  /** MatchState.lastSeq in the same snapshot as the totals (0 without a state): newer data has a higher or equal value. */
  asOfSeq: number;
  entries: LeaderboardEntry[];
}

export type SubmitResult =
  | { kind: "created"; prediction: PredictionView }
  | { kind: "match_not_found" }
  | { kind: "duplicate" }
  | { kind: "closed"; reason: Exclude<Eligibility, { open: true }>["reason"] };

export interface SubmitPredictionParams {
  userId: string;
  matchId: string;
  innings: number;
  over: number;
  bucket: ApiBucket;
}

export interface PredictionRepositoryOptions {
  /**
   * Test hook: runs inside the submission transaction right after the
   * MatchState row is locked (to hold the lock in concurrency tests).
   */
  afterLock?: (matchId: string) => Promise<void>;
}

/** Most entries a leaderboard returns. */
export const LEADERBOARD_LIMIT = 50;
/** Most predictions GET .../predictions/me returns (newest overs first). */
export const MY_PREDICTIONS_LIMIT = 50;

const SUBMIT_TRANSACTION = {
  isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
  maxWait: 5_000,
  timeout: 15_000,
} as const;

interface PredictionRow {
  id: string;
  matchId: string;
  loopNo: number;
  innings: number;
  over: number;
  bucket: PredictionBucket;
  status: PredictionStatus;
  points: number;
  actualRuns: number | null;
  createdAt: Date;
  settledAt: Date | null;
}

function toView(row: PredictionRow): PredictionView {
  return {
    id: row.id,
    matchId: row.matchId,
    loopNo: row.loopNo,
    innings: row.innings,
    over: row.over,
    bucket: toApiBucket(row.bucket),
    status: row.status,
    points: row.points,
    actualRuns: row.actualRuns,
    createdAt: row.createdAt,
    settledAt: row.settledAt,
  };
}

interface LockedStateRow {
  loopNo: number;
  innings: number;
  maxLegalBalls: number;
  isCompleted: boolean;
  matchStatus: string;
}

export function createPredictionRepository(db: PredictionDatabase, options: PredictionRepositoryOptions = {}) {
  async function submitPrediction(params: SubmitPredictionParams): Promise<SubmitResult> {
    const { userId, matchId, innings, over } = params;
    const bucket = toDbBucket(params.bucket);

    return db.$transaction(async (tx) => {
      // 1. The lock persistDelivery's compare-and-update takes (the match's MatchState row).
      const locked = await tx.$queryRaw<LockedStateRow[]>`
        SELECT s."loopNo", s."innings", s."maxLegalBalls", s."isCompleted", m."status"::text AS "matchStatus"
        FROM "MatchState" s
        JOIN "Match" m ON m."id" = s."matchId"
        WHERE s."matchId" = ${matchId}
        FOR UPDATE OF s`;
      const state = locked[0];
      if (state === undefined) {
        const match = await tx.$queryRaw<{ id: string }[]>`SELECT m."id" FROM "Match" m WHERE m."id" = ${matchId}`;
        return match.length === 0 ? { kind: "match_not_found" as const } : { kind: "closed" as const, reason: "NOT_OPEN" as const };
      }
      await options.afterLock?.(matchId);

      // 2. Under the lock: the last over of this loop and innings with a delivery.
      const [{ lastStartedOver }] = await tx.$queryRaw<[{ lastStartedOver: number | null }]>`
        SELECT max(b."over")::int AS "lastStartedOver"
        FROM "Ball" b
        WHERE b."matchId" = ${matchId} AND b."loopNo" = ${state.loopNo} AND b."innings" = ${state.innings}`;

      const eligibility = predictionEligibility({ ...state, lastStartedOver }, { innings, over });
      if (!eligibility.open) return { kind: "closed" as const, reason: eligibility.reason };

      // 3. The loop is the server's; the unique key is the final duplicate guard.
      const inserted = await tx.$queryRaw<PredictionRow[]>`
        INSERT INTO "Prediction" ("id", "userId", "matchId", "loopNo", "innings", "over", "bucket")
        VALUES (${randomUUID()}, ${userId}, ${matchId}, ${state.loopNo}, ${innings}, ${over}, ${bucket}::"PredictionBucket")
        ON CONFLICT ("userId", "matchId", "loopNo", "innings", "over") DO NOTHING
        RETURNING "id", "matchId", "loopNo", "innings", "over", "bucket"::text AS "bucket", "status"::text AS "status",
                  "points", "actualRuns", "createdAt", "settledAt"`;
      const row = inserted[0];
      if (row === undefined) return { kind: "duplicate" as const };
      return { kind: "created" as const, prediction: toView(row) };
    }, SUBMIT_TRANSACTION);
  }

  /**
   * The user's predictions for the match, newest over first, and the match's
   * current loop (null without a MatchState); null for an unknown match.
   */
  async function listUserPredictions(
    userId: string,
    matchId: string,
    limit = MY_PREDICTIONS_LIMIT,
  ): Promise<{ currentLoopNo: number | null; predictions: PredictionView[] } | null> {
    const head = await db.$queryRaw<{ matchExists: boolean; currentLoopNo: number | null }[]>`
      SELECT EXISTS (SELECT 1 FROM "Match" m WHERE m."id" = ${matchId}) AS "matchExists",
             (SELECT s."loopNo" FROM "MatchState" s WHERE s."matchId" = ${matchId}) AS "currentLoopNo"`;
    if (!head[0]?.matchExists) return null;
    const rows = await db.$queryRaw<PredictionRow[]>`
      SELECT "id", "matchId", "loopNo", "innings", "over", "bucket"::text AS "bucket", "status"::text AS "status",
             "points", "actualRuns", "createdAt", "settledAt"
      FROM "Prediction"
      WHERE "userId" = ${userId} AND "matchId" = ${matchId}
      ORDER BY "loopNo" DESC, "innings" DESC, "over" DESC
      LIMIT ${limit}`;
    return { currentLoopNo: head[0].currentLoopNo, predictions: rows.map(toView) };
  }

  /**
   * Total points per user over every prediction of the match (all loops), in
   * ONE statement (one snapshot): users with at least one prediction only,
   * each counted once (grouped by user id). Ranked by points, ties sharing a
   * rank (1, 1, 3); tied users are listed by name, then id. Only the user id
   * and display name are read from User: never the email or password hash.
   * Null for an unknown match.
   */
  async function loadLeaderboard(matchId: string, limit = LEADERBOARD_LIMIT): Promise<Leaderboard | null> {
    const rows = await db.$queryRaw<
      { matchExists: boolean; asOfSeq: number | null; userId: string | null; name: string | null; points: number | null; rank: number | null }[]
    >`
      WITH totals AS (
        SELECT p."userId", SUM(p."points")::int AS "points"
        FROM "Prediction" p
        WHERE p."matchId" = ${matchId}
        GROUP BY p."userId"
      ), ranked AS (
        SELECT t."userId", u."name", t."points", RANK() OVER (ORDER BY t."points" DESC)::int AS "rank"
        FROM totals t
        JOIN "User" u ON u."id" = t."userId"
      ), top AS (
        SELECT * FROM ranked ORDER BY "points" DESC, "name" ASC, "userId" ASC LIMIT ${limit}
      )
      SELECT EXISTS (SELECT 1 FROM "Match" m WHERE m."id" = ${matchId}) AS "matchExists",
             (SELECT s."lastSeq" FROM "MatchState" s WHERE s."matchId" = ${matchId}) AS "asOfSeq",
             top."userId", top."name", top."points", top."rank"
      FROM (SELECT 1) AS one
      LEFT JOIN top ON true
      ORDER BY top."points" DESC NULLS LAST, top."name" ASC, top."userId" ASC`;
    const first = rows[0];
    if (first === undefined || !first.matchExists) return null;
    const entries: LeaderboardEntry[] = rows
      .filter((row) => row.userId !== null)
      .map((row) => ({ rank: row.rank!, userId: row.userId!, name: row.name!, points: row.points! }));
    return { matchId, asOfSeq: first.asOfSeq ?? 0, entries };
  }

  return { submitPrediction, listUserPredictions, loadLeaderboard };
}

export type PredictionRepository = ReturnType<typeof createPredictionRepository>;
