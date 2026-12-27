import { describe, expect, it } from "vitest";
import {
  API_BUCKETS,
  bucketForRuns,
  pointsByDbBucket,
  pointsFor,
  toApiBucket,
  toDbBucket,
} from "../../src/modules/predictions/predictions.scoring.js";

describe("bucketForRuns: boundaries", () => {
  it.each([
    [0, "0-5"],
    [5, "0-5"],
    [6, "6-10"],
    [10, "6-10"],
    [11, "11+"],
    [36, "11+"],
  ])("%i runs fall in %s", (runs, bucket) => {
    expect(bucketForRuns(runs)).toBe(bucket);
  });

  it.each([-1, 1.5, Number.NaN])("rejects %s", (runs) => {
    expect(() => bucketForRuns(runs)).toThrow(RangeError);
  });
});

describe("pointsFor", () => {
  it.each<[number, (typeof API_BUCKETS)[number], number]>([
    // The specification's examples.
    [4, "0-5", 10],
    [8, "6-10", 10],
    [5, "6-10", 3],
    [12, "6-10", 3],
    [12, "0-5", 0],
    // Every boundary from both sides.
    [5, "0-5", 10],
    [6, "0-5", 3],
    [6, "6-10", 10],
    [10, "6-10", 10],
    [10, "11+", 3],
    [11, "11+", 10],
    [11, "6-10", 3],
    [5, "11+", 0],
    [11, "0-5", 0],
  ])("%i runs, predicted %s → %i points", (runs, bucket, points) => {
    expect(pointsFor(bucket, runs)).toBe(points);
  });

  it("awards exactly 10, 3 and 0 across the three buckets", () => {
    for (const runs of [0, 5, 6, 10, 11, 20]) {
      expect(API_BUCKETS.map((bucket) => pointsFor(bucket, runs)).sort((a, b) => a - b)).toEqual(
        runs <= 5 || runs >= 11 ? [0, 3, 10] : [3, 3, 10],
      );
    }
  });

  it("pointsByDbBucket agrees with pointsFor", () => {
    for (const runs of [0, 5, 6, 10, 11]) {
      const byDb = pointsByDbBucket(runs);
      for (const bucket of API_BUCKETS) expect(byDb[toDbBucket(bucket)]).toBe(pointsFor(bucket, runs));
    }
  });
});

describe("bucket spellings", () => {
  it("maps API and database values both ways", () => {
    expect(API_BUCKETS.map(toDbBucket)).toEqual(["RUNS_0_5", "RUNS_6_10", "RUNS_11_PLUS"]);
    expect(API_BUCKETS.map((bucket) => toApiBucket(toDbBucket(bucket)))).toEqual([...API_BUCKETS]);
  });
});
