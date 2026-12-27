/**
 * Which deliveries get AI commentary (COMMENTARY_BALLS).
 *
 * "all": every ball, one AI call each (about 24 a minute at the demo's
 * 2.5 s cadence), which can exhaust a provider's free-tier rate limits.
 * "key": only the balls worth a line: boundaries, wickets and the last
 * legal ball of each over, which shows how the over went (about 2-3 calls
 * per over).
 */
import type { Delivery } from "../scoring/scoring.types.js";

export type CommentaryBalls = "all" | "key";

/** A four, a six, a wicket, or the ball that completes an over. */
export function isKeyDelivery(delivery: Delivery): boolean {
  if (delivery.wicketType !== null) return true;
  if (delivery.runsBat === 4 || delivery.runsBat === 6) return true;
  const legal = delivery.widePenalty === 0 && delivery.noBallPenalty === 0;
  return legal && delivery.legalBallsAfter > 0 && delivery.legalBallsAfter % 6 === 0;
}

export function shouldComment(mode: CommentaryBalls, delivery: Delivery): boolean {
  return mode === "all" || isKeyDelivery(delivery);
}
