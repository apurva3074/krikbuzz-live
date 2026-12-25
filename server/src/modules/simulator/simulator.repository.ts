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
import type { Delivery, InningsConfig, InningsState } from "../scoring/scoring.types.js";
import { DEMO_INNINGS_CONFIG } from "./simulator.config.js";
import { SimulatorRepositoryError } from "./simulator.errors.js";
import { openingInningsState } from "./simulator.innings.js";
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
  matchState: {
    updateMany(args: { where: { matchId: string; lastSeq: number }; data: MatchStateUpdateData }): Promise<{ count: number }>;
    findUnique(args: { where: { matchId: string } }): Promise<MatchState | null>;
  };
  ball: {
    create(args: { data: BallCreateData }): Promise<unknown>;
    findMany(args: { where: { matchId: string }; orderBy: { seq: "asc" } }): Promise<Ball[]>;
  };
  $executeRawUnsafe(query: string): Promise<number>;
}

export interface SimulatorDatabase {
  match: {
    create(args: { data: { id: string; name: string; state: { create: MatchStateUpdateData } } }): Promise<unknown>;
    updateMany(args: { where: { id: string }; data: { status: MatchStatus } }): Promise<{ count: number }>;
  };
  matchState: Pick<SimulatorTransactionClient["matchState"], "findUnique">;
  ball: Pick<SimulatorTransactionClient["ball"], "findMany">;
  $transaction<R>(
    fn: (tx: SimulatorTransactionClient) => Promise<R>,
    options: { isolationLevel: Prisma.TransactionIsolationLevel; maxWait: number; timeout: number },
  ): Promise<R>;
}

/** Interactive-transaction limits for one delivery (two writes). */
const PERSIST_TRANSACTION = {
  isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
  maxWait: 5_000,
  timeout: 15_000,
} as const;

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

/** MatchState and every Ball of a match, read from one database snapshot. */
export interface RecoverySnapshot {
  persisted: PersistedState;
  /** All Ball rows, seq ascending, not filtered by MatchState.lastSeq. */
  deliveries: Delivery[];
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
  if (problems.length > 0) {
    throw new SimulatorRepositoryError("INVALID_PERSIST_REQUEST", `Cannot persist delivery: ${problems.join("; ")}`);
  }
}

export function createSimulatorRepository(db: SimulatorDatabase) {
  /**
   * Creates a Match (status UPCOMING) with its opening MatchState (loop 1,
   * innings 1, lastSeq 0, no target) in one nested create, so either both
   * rows exist or neither does. Returns the opening state.
   */
  async function createMatchWithState(params: { matchId: string; name: string }): Promise<InningsState> {
    const opening = openingInningsState({ matchId: params.matchId, loopNo: 1, innings: 1, lastSeq: 0, target: null });
    const stateData = toMatchStateUpdateData(opening, DEMO_INNINGS_CONFIG);
    try {
      await db.match.create({ data: { id: params.matchId, name: params.name, state: { create: stateData } } });
    } catch (error) {
      if (isKnownPrismaError(error, "P2002")) {
        throw new SimulatorRepositoryError("MATCH_ALREADY_EXISTS", `Match ${params.matchId} already exists`, { cause: error });
      }
      throw databaseError(`creating match ${params.matchId}`, error);
    }
    return opening;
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
   * snapshot as the state: use loadRecoverySnapshot for that.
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
   */
  async function persistDelivery(params: PersistDeliveryParams): Promise<{ lastSeq: number }> {
    checkPersistRequest(params);
    const { matchId, expectedLastSeq, delivery, nextState } = params;
    // Mapper validation (engine, simulator and INTEGER rules) before any I/O.
    const stateData = toMatchStateUpdateData(nextState, DEMO_INNINGS_CONFIG);
    const ballData = toBallCreateData(delivery);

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
   * MatchState and every Ball of the match from one REPEATABLE READ, READ
   * ONLY transaction: PostgreSQL takes the snapshot at the first query, so
   * deliveries committed meanwhile are invisible to both reads. Balls are
   * not filtered by lastSeq, so recovery can detect unexpected extra rows.
   * Returns null only when the match has neither a MatchState nor any Ball;
   * Ball history without a MatchState throws MATCH_STATE_NOT_FOUND.
   */
  async function loadRecoverySnapshot(matchId: string): Promise<RecoverySnapshot | null> {
    let records;
    try {
      records = await db.$transaction(async (tx) => {
        // Must precede every query of the transaction.
        await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY");
        const state = await tx.matchState.findUnique({ where: { matchId } });
        const balls = await tx.ball.findMany({ where: { matchId }, orderBy: { seq: "asc" } });
        return { state, balls };
      }, SNAPSHOT_TRANSACTION);
    } catch (error) {
      throw databaseError(`reading the recovery snapshot of match ${matchId}`, error);
    }
    const { state, balls } = records;
    if (state === null) {
      if (balls.length === 0) return null;
      throw new SimulatorRepositoryError(
        "MATCH_STATE_NOT_FOUND",
        `Match ${matchId} has ${balls.length} Ball rows but no MatchState`,
      );
    }
    return { persisted: fromMatchStateRecord(state), deliveries: balls.map(fromBallRecord) };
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

  return { createMatchWithState, loadState, loadAllDeliveries, persistDelivery, loadRecoverySnapshot, updateMatchStatus };
}

export type SimulatorRepository = ReturnType<typeof createSimulatorRepository>;
