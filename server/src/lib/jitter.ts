/**
 * Full jitter for retry backoff: the delay is drawn uniformly from
 * [0, capMs], where capMs is the caller's existing exponential backoff (with
 * its maximum already applied), so the bounds never change. Without a random
 * source the delay is exactly capMs, the previous deterministic behaviour.
 *
 * Production passes Math.random so that clients and instances that failed
 * together do not retry together; tests inject a fixed source.
 */
export type RetryRandom = () => number;

export function fullJitter(capMs: number, random?: RetryRandom): number {
  if (random === undefined) return capMs;
  const value = random();
  // A misbehaving source never widens the bounds.
  const unit = Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 1;
  return Math.round(unit * capMs);
}
