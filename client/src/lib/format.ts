/** Cricket overs notation from a count of legal deliveries: 38 → "6.2". */
export function formatOvers(legalBalls: number): string {
  if (!Number.isInteger(legalBalls) || legalBalls < 0) {
    throw new RangeError(`legalBalls must be a non-negative integer, got ${legalBalls}`)
  }
  return `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`
}
