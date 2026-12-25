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
