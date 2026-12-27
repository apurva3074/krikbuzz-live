/**
 * Over-runs prediction buckets and points. Pure: the single definition used
 * by validation, settlement and tests.
 *
 * Buckets, in order: 0-5 → 6-10 → 11+ (runs scored in the over, extras
 * included). Points: the correct bucket 10, a neighbouring bucket 3, two
 * buckets away 0.
 */
import type { PredictionBucket } from "../../generated/prisma/enums.js";

/** API spellings, in bucket order. */
export const API_BUCKETS = ["0-5", "6-10", "11+"] as const;
export type ApiBucket = (typeof API_BUCKETS)[number];

/** Database values, in the same order as API_BUCKETS. */
export const DB_BUCKETS = ["RUNS_0_5", "RUNS_6_10", "RUNS_11_PLUS"] as const satisfies readonly PredictionBucket[];

export const POINTS_CORRECT = 10;
export const POINTS_NEIGHBOUR = 3;
export const POINTS_MISS = 0;

export function toDbBucket(bucket: ApiBucket): PredictionBucket {
  return DB_BUCKETS[API_BUCKETS.indexOf(bucket)]!;
}

export function toApiBucket(bucket: PredictionBucket): ApiBucket {
  const index = (DB_BUCKETS as readonly string[]).indexOf(bucket);
  if (index === -1) throw new RangeError(`unknown prediction bucket ${String(bucket)}`);
  return API_BUCKETS[index]!;
}

/** Position of the bucket the runs fall in: 0 (0-5), 1 (6-10) or 2 (11+). */
export function bucketIndexForRuns(runs: number): 0 | 1 | 2 {
  if (!Number.isSafeInteger(runs) || runs < 0) throw new RangeError(`runs must be a non-negative integer, got ${runs}`);
  if (runs <= 5) return 0;
  if (runs <= 10) return 1;
  return 2;
}

export function bucketForRuns(runs: number): ApiBucket {
  return API_BUCKETS[bucketIndexForRuns(runs)];
}

/** Points for predicting `bucket` when `runs` were scored. */
export function pointsFor(bucket: ApiBucket, runs: number): number {
  const distance = Math.abs(API_BUCKETS.indexOf(bucket) - bucketIndexForRuns(runs));
  if (distance === 0) return POINTS_CORRECT;
  if (distance === 1) return POINTS_NEIGHBOUR;
  return POINTS_MISS;
}

/** Points for every bucket at once (settlement awards them in one UPDATE). */
export function pointsByDbBucket(runs: number): Record<PredictionBucket, number> {
  return {
    RUNS_0_5: pointsFor("0-5", runs),
    RUNS_6_10: pointsFor("6-10", runs),
    RUNS_11_PLUS: pointsFor("11+", runs),
  };
}
