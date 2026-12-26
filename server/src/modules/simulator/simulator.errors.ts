/** Why the delivery generator could not produce a delivery. */
export type DeliveryGeneratorErrorCode =
  | "INNINGS_COMPLETED"
  | "INVALID_CONFIG"
  | "INVALID_ROSTER"
  | "INVALID_WEIGHTS"
  | "INVALID_RANDOM"
  | "NO_ELIGIBLE_BOWLER"
  | "NO_NEXT_BATTER";

/**
 * Thrown by the delivery generator when its inputs make a valid delivery
 * impossible. It never wraps a `ScoringError`: the generator does not call
 * the scoring engine.
 */
export class DeliveryGeneratorError extends Error {
  readonly code: DeliveryGeneratorErrorCode;

  constructor(code: DeliveryGeneratorErrorCode, message: string) {
    super(message);
    this.name = "DeliveryGeneratorError";
    this.code = code;
  }
}

/** Why a persisted record or an innings transition was rejected. */
export type SimulatorStateErrorCode =
  | "INVALID_RECORD"
  | "UNSUPPORTED_DISMISSAL"
  | "UNSUPPORTED_EXTRA_TYPE"
  | "INVALID_OPENING_STATE"
  | "INVALID_TRANSITION";

/**
 * Thrown by the pure persistence mappers and innings transition helpers.
 * When the scoring engine rejected the state, its `ScoringError` is `cause`.
 */
export class SimulatorStateError extends Error {
  readonly code: SimulatorStateErrorCode;

  constructor(code: SimulatorStateErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "SimulatorStateError";
    this.code = code;
  }
}

/** Why the simulator repository could not read or write a match. */
export type SimulatorRepositoryErrorCode =
  /** createMatchWithState: the Match (or its MatchState) already exists. */
  | "MATCH_ALREADY_EXISTS"
  /** updateMatchStatus: no Match with this id. */
  | "MATCH_NOT_FOUND"
  /** persistDelivery: no MatchState row for the match. */
  | "MATCH_STATE_NOT_FOUND"
  /** persistDelivery: MatchState.lastSeq is not the expected one (see actualLastSeq). */
  | "STALE_STATE"
  /** persistDelivery: a Ball with this (matchId, seq) already exists. */
  | "DUPLICATE_SEQUENCE"
  /** persistDelivery: the delivery, next state and expected seq disagree. */
  | "INVALID_PERSIST_REQUEST"
  /** A read was asked for with invalid arguments (e.g. loadDeliveriesAfter). */
  | "INVALID_QUERY"
  /** loadMatchSnapshot: MatchState.lastSeq disagrees with the stored Ball history. */
  | "INCONSISTENT_SNAPSHOT"
  /** A match's team1Id/team2Id names a Team row that does not exist (seed the teams: npm run db:seed:teams). */
  | "TEAMS_NOT_FOUND"
  /** The process's connection pool had no free connection in time (P2024 / transaction start timeout); see cause. */
  | "POOL_EXHAUSTED"
  /** Any other database failure (constraint, trigger, timeout, connection); see cause. */
  | "DATABASE_ERROR";

/**
 * Thrown by the simulator repository. Nothing is retried inside the
 * repository; whether to reload, retry or stop is the caller's decision.
 */
export class SimulatorRepositoryError extends Error {
  readonly code: SimulatorRepositoryErrorCode;
  /** For STALE_STATE: the lastSeq actually stored. */
  readonly actualLastSeq?: number;

  constructor(
    code: SimulatorRepositoryErrorCode,
    message: string,
    options?: { cause?: unknown; actualLastSeq?: number },
  ) {
    super(message, options?.cause === undefined ? undefined : { cause: options.cause });
    this.name = "SimulatorRepositoryError";
    this.code = code;
    if (options?.actualLastSeq !== undefined) this.actualLastSeq = options.actualLastSeq;
  }
}
