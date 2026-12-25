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
