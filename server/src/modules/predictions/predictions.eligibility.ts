/**
 * Which over a prediction may be made for, decided from authoritative
 * database state read under the MatchState row lock (pure: no I/O).
 *
 * Open: an over of the CURRENT innings that has not started (no delivery of
 * it is persisted: a wide or no-ball also starts an over), and during the
 * first innings also over 0 of the second innings. The loop is always the
 * current MatchState.loopNo. Everything else is closed:
 * - an over that started, or an innings already finished: OVER_STARTED;
 * - a later innings (other than innings 2, over 0, during innings 1), or a
 *   match that is not LIVE: NOT_OPEN;
 * - an over beyond the innings' limit (maxLegalBalls / 6): INVALID_OVER.
 */

export interface EligibilityState {
  matchStatus: string;
  loopNo: number;
  innings: number;
  maxLegalBalls: number;
  isCompleted: boolean;
  /** Highest over of the current loop and innings with a persisted delivery; null before the first. */
  lastStartedOver: number | null;
}

export interface PredictionTarget {
  innings: number;
  over: number;
}

export type Eligibility = { open: true } | { open: false; reason: "OVER_STARTED" | "NOT_OPEN" | "INVALID_OVER" };

/** Overs in an innings of `maxLegalBalls` legal balls (20 for the demo T20). */
export function oversPerInnings(maxLegalBalls: number): number {
  return Math.ceil(maxLegalBalls / 6);
}

export function predictionEligibility(state: EligibilityState, target: PredictionTarget): Eligibility {
  if (!Number.isInteger(target.over) || target.over < 0 || target.over >= oversPerInnings(state.maxLegalBalls)) {
    return { open: false, reason: "INVALID_OVER" };
  }
  if (state.matchStatus !== "LIVE" || state.isCompleted) return { open: false, reason: "NOT_OPEN" };

  if (target.innings === state.innings) {
    const started = state.lastStartedOver !== null && target.over <= state.lastStartedOver;
    return started ? { open: false, reason: "OVER_STARTED" } : { open: true };
  }
  if (target.innings < state.innings) return { open: false, reason: "OVER_STARTED" };
  // A later innings: only the first over of the second innings, during the first.
  if (state.innings === 1 && target.innings === 2 && target.over === 0) return { open: true };
  return { open: false, reason: "NOT_OPEN" };
}
