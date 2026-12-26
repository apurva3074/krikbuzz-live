import type { RandomFn } from "./simulator.types.js";

/**
 * A seeded pseudo-random function (mulberry32): the same seed always yields
 * the same sequence of numbers in [0, 1). Not cryptographically secure; it
 * is for reproducible simulations and tests only.
 */
export function createSeededRandom(seed: number): RandomFn {
  if (!Number.isInteger(seed)) {
    throw new TypeError("seed must be an integer");
  }
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
