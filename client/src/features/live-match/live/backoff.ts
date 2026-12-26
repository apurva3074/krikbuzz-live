/**
 * Bounded exponential backoff with full jitter, as docs/realtime.md advises
 * ("a random delay, for example up to 1 s, doubling to at most 30 s, and at
 * least Retry-After when present").
 */

export interface BackoffPolicy {
  /** Cap of the first delay. */
  initialDelayMs: number
  /** Largest cap. */
  maxDelayMs: number
  /** Lower bound of every delay, so a jitter near 0 never retries at once. */
  minDelayMs: number
  /** Attempts allowed before giving up (Infinity = never give up). */
  maxAttempts: number
}

export const DEFAULT_RECONNECT_POLICY: BackoffPolicy = {
  initialDelayMs: 1_000,
  maxDelayMs: 30_000,
  minDelayMs: 250,
  maxAttempts: 10,
}

/**
 * Delay before retry number `attempt` (0-based): uniform in
 * [minDelayMs, min(maxDelayMs, initialDelayMs × 2^attempt)], and never less
 * than `atLeastMs` (for example a Retry-After).
 */
export function backoffDelay(attempt: number, policy: BackoffPolicy, random: () => number, atLeastMs = 0): number {
  const cap = Math.min(policy.maxDelayMs, policy.initialDelayMs * 2 ** Math.min(attempt, 30))
  const low = Math.min(policy.minDelayMs, cap)
  const jittered = low + random() * (cap - low)
  return Math.round(Math.max(jittered, atLeastMs))
}
