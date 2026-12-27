/**
 * PostgreSQL persistence for the simulator, through an injected Prisma
 * client (this module never imports the shared client in src/lib/prisma.ts).
 *
 * All conversions go through simulator.mappers.ts and every MatchState row is
 * written with DEMO_INNINGS_CONFIG, the only config recovery accepts. The
 * repository holds no cricket logic and never retries: on STALE_STATE the
 * caller reloads; on any other error it decides whether to stop.
 */
import { type Ball, type MatchState, type MatchStatus, Prisma } from "../../generated/prisma/client.js";
import { isPoolExhaustedError } from "../../lib/prismaErrors.js";
import { settlePredictionsForBall } from "../predictions/predictions.settlement.js";
import type { Delivery, InningsConfig, InningsState } from "../scoring/scoring.types.js";
import { DEMO_INNINGS_CONFIG } from "./simulator.config.js";
import { SimulatorRepositoryError } from "./simulator.errors.js";
import { INT4_MAX, openingInningsState } from "./simulator.innings.js";
import {
  type BallCreateData,
  fromBallRecord,
  fromMatchStateRecord,
  type MatchStateUpdateData,
  toBallCreateData,
  toMatchStateUpdateData,
} from "./simulator.mappers.js";

/**
 * The Prisma calls the repository makes, as a structural type. Any Prisma
 * client of this schema satisfies it, whatever its client options (the
 * shared client in src/lib/prisma.ts sets a global `omit`, which changes
 * its generic type).
 */
export interface SimulatorTransactionClient {
  match: {
    findUnique(args: {
      where: { id: string };
      select: { id: true; name: true; status: true };
    }): Promise<{ id: string; name: string; status: MatchStatus } | null>;
  };
  matchState: {
    updateMany(args: { where: { matchId: string; lastSeq: number }; data: MatchStateUpdateData }): Promise<{ count: number }>;
    findUnique(args: { where: { matchId: string } }): Promise<MatchState | null>;
  };
  ball: {
    create(args: { data: BallCreateData }): Promise<unknown>;
    findMany(args: {
      where: { matchId: string; seq?: { gt: number } };
      orderBy: { seq: "asc" };
      take?: number;
    }): Promise<Ball[]>;
    findFirst(args: {
      where: { matchId: string };
      orderBy: { seq: "desc" };
      select: { seq: true };
    }): Promise<{ seq: number } | null>;
  };
  $executeRawUnsafe(query: string): Promise<number>;
  /** Tagged-template raw SELECT: interpolated values are sent as bind parameters. */
  $queryRaw<T = unknown>(query: TemplateStringsArray, ...values: unknown[]): Promise<T>;
}

/** The two sides of a match: team 1 bats in odd innings, team 2 in even ones. */
export interface MatchTeams {
  team1Id: string;
  team2Id: string;
}

export interface SimulatorDatabase {
  match: {
    create(args: {
      data: { id: string; name: string; venue?: string; team1Id?: string; team2Id?: string; state: { create: MatchStateUpdateData } };
    }): Promise<unknown>;
    updateMany(
      args:
        | { where: { id: string }; data: { status: MatchStatus } }
        | { where: { id: string; team1Id: null; team2Id: null }; data: MatchTeams },
    ): Promise<{ count: number }>;
  };
  matchState: Pick<SimulatorTransactionClient["matchState"], "findUnique">;
  ball: Pick<SimulatorTransactionClient["ball"], "findMany">;
  /** Tagged-template raw SELECT outside a transaction (loadMatchSnapshot's single statement). */
  $queryRaw<T = unknown>(query: TemplateStringsArray, ...values: unknown[]): Promise<T>;
  $transaction<R>(
    fn: (tx: SimulatorTransactionClient) => Promise<R>,
    options: { isolationLevel: Prisma.TransactionIsolationLevel; maxWait: number; timeout: number },
  ): Promise<R>;
}

/**
 * PostgreSQL channel notified, inside persistDelivery's transaction, after
 * each Ball insert. Delivered to listeners only when that transaction
 * commits. Fixed: never built from input. (It is also written literally in
 * the notify query below; a unit test keeps the two in step.)
 */
export const BALL_NOTIFICATION_CHANNEL = "krikbuzz_ball";

/** The notification payload: identifies the match and seq, nothing more. */
export interface BallNotificationPayload {
  matchId: string;
  seq: number;
}

export function ballNotificationPayload(matchId: string, seq: number): string {
  const payload: BallNotificationPayload = { matchId, seq };
  return JSON.stringify(payload);
}

/**
 * PostgreSQL channel notified, inside persistDelivery's transaction and after
 * the ball notification, when that ball settled or voided at least one
 * prediction. Same payload shape ({matchId, seq}: the ball that settled
 * them). Delivered only when the transaction commits, so listeners never see
 * a settlement that was rolled back, and always after the committed data is
 * readable. Fixed literal in the notify query below (a unit test keeps the
 * two in step).
 */
export const LEADERBOARD_NOTIFICATION_CHANNEL = "krikbuzz_leaderboard";

/** PostgreSQL rejects NOTIFY payloads of 8000 bytes or more. */
const MAX_NOTIFICATION_PAYLOAD_BYTES = 7_999;

/** Largest page loadDeliveriesAfter returns, to bound memory per read. */
export const MAX_DELIVERY_PAGE_SIZE = 1_000;

/** Interactive-transaction limits for one delivery (two writes and a notify). */
const PERSIST_TRANSACTION = {
  isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
  maxWait: 5_000,
  timeout: 15_000,
} as const;

/** loadMatchSnapshot's single row: MatchState columns (null without a state), the Match and the latest seq. */
type Nullable<T> = { [K in keyof T]: T[K] | null };
type SnapshotRow = Nullable<MatchState> & {
  matchRowId: string | null;
  matchName: string | null;
  matchStatus: string | null;
  latestSeq: number | null;
};

/** A MatchState record from a row of nullable MatchState columns, or null when the row has no state. */
function matchStateRecordFrom(row: Nullable<MatchState>): MatchState | null {
  if (row.matchId === null) return null;
  return {
    matchId: row.matchId,
    loopNo: row.loopNo!,
    innings: row.innings!,
    runs: row.runs!,
    wickets: row.wickets!,
    legalBalls: row.legalBalls!,
    strikerId: row.strikerId!,
    nonStrikerId: row.nonStrikerId!,
    currentBowlerId: row.currentBowlerId,
    previousBowlerId: row.previousBowlerId,
    dismissedBatterIds: row.dismissedBatterIds!,
    target: row.target,
    isCompleted: row.isCompleted!,
    lastSeq: row.lastSeq!,
    maxLegalBalls: row.maxLegalBalls!,
    maxWickets: row.maxWickets!,
    updatedAt: row.updatedAt!,
  };
}

/** The recovery head: what recovery needs before it reads any Ball. */
export interface RecoveryHead {
  /** The MatchState row, or null when the match has none. */
  state: MatchState | null;
  /** The highest stored seq of the match (null without balls), which may exceed state.lastSeq. */
  latestSeq: number | null;
  /** Without a MatchState only: how many Ball rows the match has (null when it has a state). */
  ballsWithoutState: number | null;
}

type RecoveryHeadRow = Nullable<MatchState> & { latestSeq: number | null; ballsWithoutState: number | null };

/**
 * The recovery head in ONE statement (one database snapshot for all of it).
 * Inside the recovery transaction it is the first query, so it fixes the
 * transaction's snapshot for every page read after it. The ball count is
 * computed only when there is no MatchState (it scans the match's balls).
 */
export async function readRecoveryHead(client: Pick<SimulatorTransactionClient, "$queryRaw">, matchId: string): Promise<RecoveryHead> {
  const rows = await client.$queryRaw<RecoveryHeadRow[]>`
    SELECT
      s."matchId", s."loopNo", s."innings", s."runs", s."wickets", s."legalBalls",
      s."strikerId", s."nonStrikerId", s."currentBowlerId", s."previousBowlerId",
      s."dismissedBatterIds", s."target", s."isCompleted", s."lastSeq",
      s."maxLegalBalls", s."maxWickets", s."updatedAt",
      (SELECT max(b."seq") FROM "Ball" b WHERE b."matchId" = ${matchId}) AS "latestSeq",
      CASE WHEN s."matchId" IS NULL
        THEN (SELECT count(*)::int FROM "Ball" b WHERE b."matchId" = ${matchId})
      END AS "ballsWithoutState"
    FROM (SELECT 1) AS one
    LEFT JOIN "MatchState" s ON s."matchId" = ${matchId}`;
  if (rows.length !== 1) {
    throw new SimulatorRepositoryError("DATABASE_ERROR", `The recovery head query of match ${matchId} returned ${rows.length} rows`);
  }
  const row = rows[0]!;
  return { state: matchStateRecordFrom(row), latestSeq: row.latestSeq, ballsWithoutState: row.ballsWithoutState };
}

/** Limits for the full-history recovery read: generous, never unlimited. */
const SNAPSHOT_TRANSACTION = {
  isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
  maxWait: 5_000,
  timeout: 120_000,
} as const;

export interface PersistedState {
  state: InningsState;
  config: InningsConfig;
}

/** Balls per page of the recovery read (the largest page any delivery read returns). */
export const RECOVERY_PAGE_SIZE = MAX_DELIVERY_PAGE_SIZE;

/** What readRecoveryHistory hands over, in order, from one database snapshot. */
export interface RecoveryHistoryVisitor {
  /** The persisted MatchState and config (from the recovery head), before any Ball is read. */
  start(persisted: PersistedState): void;
  /**
   * The next page: 1 to RECOVERY_PAGE_SIZE balls, seq ascending, continuing
   * the previous page, NOT filtered by MatchState.lastSeq. Return false to
   * stop reading (verification failed, or leadership was lost).
   */
  page(deliveries: Delivery[]): boolean;
}

/** An error raised by a mapper or the visitor inside the recovery read: rethrown unchanged. */
class PassThrough {
  constructor(readonly error: unknown) {}
}

const passThrough = <T>(run: () => T): T => {
  try {
    return run();
  } catch (error) {
    throw new PassThrough(error);
  }
};

/**
 * A match's current state as one consistent read: the Match identity and
 * status, its MatchState, and `lastSeq`, the seq of the latest persisted
 * Ball (0 before the first ball), which the state includes.
 */
export interface MatchSnapshot {
  match: { id: string; name: string; status: MatchStatus };
  state: InningsState;
  config: InningsConfig;
  lastSeq: number;
}

export interface PersistDeliveryParams {
  matchId: string;
  /** MatchState.lastSeq the delivery was generated from. */
  expectedLastSeq: number;
  /** The delivery as applyDelivery returned it. */
  delivery: Delivery;
  /** The state after it: applyDelivery's, or nextInningsState(...) when the innings ended. */
  nextState: InningsState;
}

function isKnownPrismaError(error: unknown, code: string): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === code;
}

function databaseError(action: string, error: unknown): SimulatorRepositoryError {
  if (error instanceof SimulatorRepositoryError) return error;
  if (isPoolExhaustedError(error)) {
    return new SimulatorRepositoryError("POOL_EXHAUSTED", `No free database connection while ${action}`, { cause: error });
  }
  return new SimulatorRepositoryError("DATABASE_ERROR", `Database error while ${action}`, { cause: error });
}

/** Input checks done before any database work. */
function checkPersistRequest({ matchId, expectedLastSeq, delivery, nextState }: PersistDeliveryParams): void {
  const problems: string[] = [];
  if (!Number.isInteger(expectedLastSeq) || expectedLastSeq < 0) problems.push(`expectedLastSeq ${expectedLastSeq} is invalid`);
  if (delivery.matchId !== matchId) problems.push(`delivery is for match ${delivery.matchId}`);
  if (nextState.matchId !== matchId) problems.push(`next state is for match ${nextState.matchId}`);
  if (delivery.seq !== expectedLastSeq + 1) problems.push(`delivery seq ${delivery.seq} does not follow ${expectedLastSeq}`);
  if (nextState.lastSeq !== delivery.seq) problems.push(`next state lastSeq ${nextState.lastSeq} is not the delivery's seq ${delivery.seq}`);
  if (Buffer.byteLength(ballNotificationPayload(matchId, delivery.seq), "utf8") > MAX_NOTIFICATION_PAYLOAD_BYTES) {
    problems.push("matchId is too long for the ball notification payload");
  }
  if (problems.length > 0) {
    throw new SimulatorRepositoryError("INVALID_PERSIST_REQUEST", `Cannot persist delivery: ${problems.join("; ")}`);
  }
}

export function createSimulatorRepository(db: SimulatorDatabase) {
  /**
   * Creates a Match (status UPCOMING), with its teams when given, and its
   * opening MatchState (loop 1, innings 1, lastSeq 0, no target) in one
   * nested create, so either both rows exist or neither does. Returns the
   * opening state. A team id without a Team row is TEAMS_NOT_FOUND.
   */
  async function createMatchWithState(params: { matchId: string; name: string; venue?: string; teams?: MatchTeams }): Promise<InningsState> {
    const opening = openingInningsState({ matchId: params.matchId, loopNo: 1, innings: 1, lastSeq: 0, target: null });
    const stateData = toMatchStateUpdateData(opening, DEMO_INNINGS_CONFIG);
    try {
      await db.match.create({
        data: {
          id: params.matchId,
          name: params.name,
          ...(params.venue === undefined ? {} : { venue: params.venue }),
          ...params.teams,
          state: { create: stateData },
        },
      });
    } catch (error) {
      if (isKnownPrismaError(error, "P2002")) {
        throw new SimulatorRepositoryError("MATCH_ALREADY_EXISTS", `Match ${params.matchId} already exists`, { cause: error });
      }
      if (isKnownPrismaError(error, "P2003")) {
        throw new SimulatorRepositoryError("TEAMS_NOT_FOUND", `The teams of match ${params.matchId} do not exist`, { cause: error });
      }
      throw databaseError(`creating match ${params.matchId}`, error);
    }
    return opening;
  }

  /**
   * Sets the match's teams only if it has none yet (team1Id and team2Id both
   * null): a conditional update, so it never overwrites an assignment and is
   * safe to repeat. Touches only Match (team ids and updatedAt): never its
   * MatchState or Ball rows. Returns whether it assigned them.
   */
  async function assignMatchTeams(matchId: string, teams: MatchTeams): Promise<"assigned" | "unchanged"> {
    let count: number;
    try {
      ({ count } = await db.match.updateMany({ where: { id: matchId, team1Id: null, team2Id: null }, data: teams }));
    } catch (error) {
      if (isKnownPrismaError(error, "P2003")) {
        throw new SimulatorRepositoryError("TEAMS_NOT_FOUND", `The teams for match ${matchId} do not exist`, { cause: error });
      }
      throw databaseError(`assigning the teams of match ${matchId}`, error);
    }
    return count === 1 ? "assigned" : "unchanged";
  }

  /** The persisted state and config, or null when the match has no MatchState. */
  async function loadState(matchId: string): Promise<PersistedState | null> {
    let record;
    try {
      record = await db.matchState.findUnique({ where: { matchId } });
    } catch (error) {
      throw databaseError(`loading the state of match ${matchId}`, error);
    }
    return record === null ? null : fromMatchStateRecord(record);
  }

  /**
   * Every Ball of the match, seq ascending. A malformed row throws the
   * mapper's SimulatorStateError; nothing is skipped. Not read in the same
   * snapshot as the state: use readRecoveryHistory for that.
   */
  async function loadAllDeliveries(matchId: string): Promise<Delivery[]> {
    let records;
    try {
      records = await db.ball.findMany({ where: { matchId }, orderBy: { seq: "asc" } });
    } catch (error) {
      throw databaseError(`loading the deliveries of match ${matchId}`, error);
    }
    return records.map(fromBallRecord);
  }

  /**
   * Saves one delivery and the state after it atomically, guarded by
   * compare-and-update on MatchState.lastSeq. The MatchState UPDATE runs
   * first and takes the row lock, so a concurrent writer waits, re-checks
   * `lastSeq` against the committed row (READ COMMITTED) and gets
   * STALE_STATE. Any error rolls back both writes.
   *
   * After the Ball insert, while still holding the MatchState row lock, the
   * ball's predictions are settled in the same transaction
   * (predictions.settlement.ts): a ball that ends its over settles that
   * over's predictions; a ball that ends its innings also voids the
   * predictions for the innings' later overs. Any failure rolls back the
   * ball, the state and the settlement together. Prediction submission takes
   * the same row lock (predictions.repository.ts), so no prediction can be
   * inserted for an over once its first ball is committed.
   *
   * The same transaction then notifies BALL_NOTIFICATION_CHANNEL with
   * {"matchId","seq"} and, when it settled or voided any prediction,
   * LEADERBOARD_NOTIFICATION_CHANNEL with the same payload. PostgreSQL
   * delivers notifications only when their transaction commits, in order, so
   * a rollback, a stale state or a duplicate seq never notifies anyone.
   */
  async function persistDelivery(params: PersistDeliveryParams): Promise<{ lastSeq: number }> {
    checkPersistRequest(params);
    const { matchId, expectedLastSeq, delivery, nextState } = params;
    // Mapper validation (engine, simulator and INTEGER rules) before any I/O.
    const stateData = toMatchStateUpdateData(nextState, DEMO_INNINGS_CONFIG);
    const ballData = toBallCreateData(delivery);
    const notification = ballNotificationPayload(matchId, delivery.seq);

    try {
      await db.$transaction(async (tx) => {
        const { count } = await tx.matchState.updateMany({ where: { matchId, lastSeq: expectedLastSeq }, data: stateData });
        if (count === 0) {
          const current = await tx.matchState.findUnique({ where: { matchId } });
          if (current === null) {
            throw new SimulatorRepositoryError("MATCH_STATE_NOT_FOUND", `Match ${matchId} has no MatchState`);
          }
          throw new SimulatorRepositoryError(
            "STALE_STATE",
            `MatchState of ${matchId} is at lastSeq ${current.lastSeq}, expected ${expectedLastSeq}`,
            { actualLastSeq: current.lastSeq },
          );
        }
        await tx.ball.create({ data: ballData });
        const inningsEnded = nextState.loopNo !== delivery.loopNo || nextState.innings !== delivery.innings;
        const settlement = await settlePredictionsForBall(tx, ballData, inningsEnded);
        // pg_notify returns void, which Prisma cannot deserialize, so it is
        // called as a row source. The payload is a bind parameter; the
        // channel is a fixed literal (== BALL_NOTIFICATION_CHANNEL).
        await tx.$queryRaw`SELECT 1 AS notified FROM pg_notify('krikbuzz_ball', ${notification})`;
        if (settlement.settled + settlement.voided > 0) {
          // == LEADERBOARD_NOTIFICATION_CHANNEL; after the ball's notification.
          await tx.$queryRaw`SELECT 1 AS notified FROM pg_notify('krikbuzz_leaderboard', ${notification})`;
        }
      }, PERSIST_TRANSACTION);
    } catch (error) {
      if (error instanceof SimulatorRepositoryError) throw error;
      // Only the Ball insert can violate a unique constraint in this transaction.
      if (isKnownPrismaError(error, "P2002")) {
        throw new SimulatorRepositoryError("DUPLICATE_SEQUENCE", `Ball ${matchId}#${delivery.seq} already exists`, { cause: error });
      }
      throw databaseError(`persisting ball ${matchId}#${delivery.seq}`, error);
    }
    return { lastSeq: delivery.seq };
  }

  /**
   * Streams the match's persisted state and every Ball to `visitor`, from
   * ONE REPEATABLE READ, READ ONLY transaction: PostgreSQL takes the snapshot
   * at its first query (the single-statement recovery head), so every page
   * sees the same database state, and deliveries committed meanwhile are
   * invisible to all of them. The application role can bypass the Ball
   * append-only trigger, so this one-snapshot guarantee is required: pages
   * are never read in separate transactions.
   *
   * Balls arrive in keyset pages of at most RECOVERY_PAGE_SIZE, seq
   * ascending, until the history ends (not filtered by lastSeq, so recovery
   * can detect unexpected extra rows) or the visitor returns false. Only one
   * page is held at a time. Mapper and visitor errors are rethrown unchanged
   * after the transaction rolls back.
   *
   * Returns null only when the match has neither a MatchState nor any Ball;
   * Ball history without a MatchState throws MATCH_STATE_NOT_FOUND (no Ball
   * is read in either case).
   *
   * Limitation: the transaction still has SNAPSHOT_TRANSACTION's 120 s
   * timeout, and its duration grows with the history; paging bounds memory,
   * not the transaction.
   */
  async function readRecoveryHistory(matchId: string, visitor: RecoveryHistoryVisitor): Promise<"read" | null> {
    let outcome: "read" | null | { ballsWithoutState: number };
    try {
      outcome = await db.$transaction(async (tx) => {
        // Must precede every query of the transaction.
        await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY");
        const head = await readRecoveryHead(tx, matchId);
        if (head.state === null) return head.ballsWithoutState ? { ballsWithoutState: head.ballsWithoutState } : null;
        const state = head.state;
        passThrough(() => visitor.start(fromMatchStateRecord(state)));
        let after = 0;
        for (;;) {
          const rows = await tx.ball.findMany({
            where: { matchId, seq: { gt: after } },
            orderBy: { seq: "asc" },
            take: RECOVERY_PAGE_SIZE,
          });
          if (rows.length === 0) break;
          const page = passThrough(() => rows.map(fromBallRecord));
          if (!passThrough(() => visitor.page(page))) break;
          if (rows.length < RECOVERY_PAGE_SIZE) break;
          after = rows[rows.length - 1]!.seq;
        }
        return "read" as const;
      }, SNAPSHOT_TRANSACTION);
    } catch (error) {
      if (error instanceof PassThrough) throw error.error;
      throw databaseError(`reading the recovery history of match ${matchId}`, error);
    }
    if (outcome !== null && typeof outcome === "object") {
      throw new SimulatorRepositoryError(
        "MATCH_STATE_NOT_FOUND",
        `Match ${matchId} has ${outcome.ballsWithoutState} Ball rows but no MatchState`,
      );
    }
    return outcome;
  }

  /**
   * Up to `limit` Balls of the match with seq > afterSeq, seq ascending,
   * each read through fromBallRecord (a malformed row throws its
   * SimulatorStateError; nothing is skipped). Read-only. Invalid arguments
   * throw INVALID_QUERY before any database access.
   */
  async function loadDeliveriesAfter(matchId: string, afterSeq: number, limit: number): Promise<Delivery[]> {
    const problems: string[] = [];
    if (typeof matchId !== "string" || matchId.length === 0) problems.push("matchId must be a non-empty string");
    if (!Number.isInteger(afterSeq) || afterSeq < 0 || afterSeq > INT4_MAX) {
      problems.push(`afterSeq must be an integer from 0 to ${INT4_MAX}`);
    }
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_DELIVERY_PAGE_SIZE) {
      problems.push(`limit must be an integer from 1 to ${MAX_DELIVERY_PAGE_SIZE}`);
    }
    if (problems.length > 0) {
      throw new SimulatorRepositoryError("INVALID_QUERY", `Cannot load deliveries: ${problems.join("; ")}`);
    }

    let records;
    try {
      records = await db.ball.findMany({
        where: { matchId, seq: { gt: afterSeq } },
        orderBy: { seq: "asc" },
        take: limit,
      });
    } catch (error) {
      throw databaseError(`loading the deliveries of match ${matchId} after seq ${afterSeq}`, error);
    }
    return records.map(fromBallRecord);
  }

  /**
   * The match's current snapshot, read by ONE SQL statement (one database
   * snapshot for every row it reads: PostgreSQL gives a single statement one
   * consistent view, also under READ COMMITTED and through a transaction-mode
   * pooler), or null when the match has neither a MatchState nor any Ball.
   * One round trip and no interactive transaction, so it holds a pooled
   * connection as briefly as possible.
   *
   * `lastSeq` is MatchState.lastSeq, and is checked against the latest stored
   * Ball in the same snapshot: a mismatch (a missing or extra ball) throws
   * INCONSISTENT_SNAPSHOT rather than handing out a cursor that would make
   * a client skip or repeat deliveries. Ball history without a MatchState
   * throws MATCH_STATE_NOT_FOUND.
   */
  async function loadMatchSnapshot(matchId: string): Promise<MatchSnapshot | null> {
    if (typeof matchId !== "string" || matchId.length === 0) {
      throw new SimulatorRepositoryError("INVALID_QUERY", "Cannot load a snapshot: matchId must be a non-empty string");
    }
    let rows: SnapshotRow[];
    try {
      // Always exactly one row: the one-row FROM is LEFT JOINed to MatchState
      // and Match, and the latest seq comes from the (matchId, seq) index.
      rows = await db.$queryRaw<SnapshotRow[]>`
        SELECT
          s."matchId", s."loopNo", s."innings", s."runs", s."wickets", s."legalBalls",
          s."strikerId", s."nonStrikerId", s."currentBowlerId", s."previousBowlerId",
          s."dismissedBatterIds", s."target", s."isCompleted", s."lastSeq",
          s."maxLegalBalls", s."maxWickets", s."updatedAt",
          m."id" AS "matchRowId", m."name" AS "matchName", m."status"::text AS "matchStatus",
          (SELECT max(b."seq") FROM "Ball" b WHERE b."matchId" = ${matchId}) AS "latestSeq"
        FROM (SELECT 1) AS one
        LEFT JOIN "MatchState" s ON s."matchId" = ${matchId}
        LEFT JOIN "Match" m ON m."id" = ${matchId}`;
    } catch (error) {
      throw databaseError(`reading the snapshot of match ${matchId}`, error);
    }
    if (rows.length !== 1) {
      throw new SimulatorRepositoryError("DATABASE_ERROR", `The snapshot query of match ${matchId} returned ${rows.length} rows`);
    }
    const row = rows[0]!;
    const state = matchStateRecordFrom(row);
    const match = row.matchRowId === null ? null : { id: row.matchRowId, name: row.matchName!, status: row.matchStatus as MatchStatus };
    const latest = row.latestSeq === null ? null : { seq: row.latestSeq };
    if (state === null) {
      if (latest === null) return null;
      throw new SimulatorRepositoryError("MATCH_STATE_NOT_FOUND", `Match ${matchId} has Ball rows but no MatchState`);
    }
    if (match === null) {
      // Unreachable while the foreign key holds; never hand out a partial snapshot.
      throw new SimulatorRepositoryError("INCONSISTENT_SNAPSHOT", `MatchState of ${matchId} has no Match row`);
    }
    const latestSeq = latest?.seq ?? 0;
    if (latestSeq !== state.lastSeq) {
      throw new SimulatorRepositoryError(
        "INCONSISTENT_SNAPSHOT",
        `MatchState of ${matchId} is at lastSeq ${state.lastSeq} but the latest stored ball is seq ${latestSeq}`,
      );
    }
    const persisted = fromMatchStateRecord(state);
    return { match, state: persisted.state, config: persisted.config, lastSeq: persisted.state.lastSeq };
  }

  /** Sets Match.status. Throws MATCH_NOT_FOUND when the match does not exist. */
  async function updateMatchStatus(matchId: string, status: MatchStatus): Promise<void> {
    let count: number;
    try {
      ({ count } = await db.match.updateMany({ where: { id: matchId }, data: { status } }));
    } catch (error) {
      throw databaseError(`updating the status of match ${matchId}`, error);
    }
    if (count === 0) throw new SimulatorRepositoryError("MATCH_NOT_FOUND", `Match ${matchId} does not exist`);
  }

  return {
    createMatchWithState,
    assignMatchTeams,
    loadState,
    loadAllDeliveries,
    loadDeliveriesAfter,
    persistDelivery,
    readRecoveryHistory,
    loadMatchSnapshot,
    updateMatchStatus,
  };
}

export type SimulatorRepository = ReturnType<typeof createSimulatorRepository>;
