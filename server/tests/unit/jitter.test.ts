import { describe, expect, it } from "vitest";
import { fullJitter } from "../../src/lib/jitter.js";

describe("fullJitter", () => {
  it("returns exactly the cap without a random source", () => {
    expect(fullJitter(1_000)).toBe(1_000);
    expect(fullJitter(0)).toBe(0);
  });

  it.each([
    [0, 0],
    [0.25, 250],
    [0.5, 500],
    [0.9999, 1_000],
  ])("scales the cap by the random value %s", (value, expected) => {
    expect(fullJitter(1_000, () => value)).toBe(expected);
  });

  it.each([-1, 2, Number.NaN, Number.POSITIVE_INFINITY])("never leaves [0, cap] for a bad random value %s", (value) => {
    const delay = fullJitter(1_000, () => value);
    expect(delay).toBeGreaterThanOrEqual(0);
    expect(delay).toBeLessThanOrEqual(1_000);
  });

  it("stays within [0, cap] and spreads delays with Math.random", () => {
    const delays = Array.from({ length: 2_000 }, () => fullJitter(10_000, Math.random));
    expect(Math.min(...delays)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...delays)).toBeLessThanOrEqual(10_000);
    expect(new Set(delays).size).toBeGreaterThan(100);
    expect(delays.filter((d) => d < 5_000).length).toBeGreaterThan(500); // not all near the cap
  });
});
