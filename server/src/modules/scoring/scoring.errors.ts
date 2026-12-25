/** Why the scoring engine rejected a delivery. */
export type ScoringErrorCode =
  | "INVALID_CONFIG"
  | "INVALID_STATE"
  | "INNINGS_COMPLETED"
  | "CONTEXT_MISMATCH"
  | "INVALID_SEQUENCE"
  | "WRONG_OVER"
  | "BATTER_MISMATCH"
  | "INVALID_RUNS"
  | "INVALID_EXTRAS"
  | "INVALID_BOWLER"
  | "INVALID_WICKET"
  | "INVALID_NEXT_BATTER";

/**
 * A delivery that cannot be applied to the given innings state. Thrown by
 * the pure scoring engine; translating it into an HTTP error is the job of
 * whichever layer calls the engine.
 */
export class ScoringError extends Error {
  readonly code: ScoringErrorCode;

  constructor(code: ScoringErrorCode, message: string) {
    super(message);
    this.name = "ScoringError";
    this.code = code;
  }
}
