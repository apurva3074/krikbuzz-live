/**
 * The commentary request for one persisted delivery. Pure: every fact in the
 * prompt comes from the Delivery (and player names), so the model is only
 * asked to phrase what happened, never to work out a score.
 */
import { z } from "zod";
import type { AiRequest } from "../ai/ai.client.js";
import type { PlayerNames } from "../realtime/realtime.messages.js";
import type { Delivery, WicketType } from "../scoring/scoring.types.js";

/** Longest stored line (characters); also bounds the NOTIFY payload. */
export const COMMENTARY_MAX_CHARS = 280;

export const commentaryOutputSchema = z.object({
  /** One line of commentary. */
  line: z.string(),
});

const WICKET_WORDS: Record<WicketType, string> = {
  bowled: "bowled",
  caught: "caught",
  lbw: "lbw",
  stumped: "stumped",
  hitWicket: "hit wicket",
  runOut: "run out",
};

/** "12.3": completed overs and legal balls, after this delivery. */
export function oversText(legalBalls: number): string {
  return `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;
}

/** What happened on the ball, in plain words (no inference). */
export function deliveryOutcome(delivery: Delivery, names: PlayerNames): string {
  const parts: string[] = [];
  if (delivery.widePenalty === 1) parts.push(delivery.wideCompletedRuns > 0 ? `wide, plus ${delivery.wideCompletedRuns} run(s)` : "wide");
  if (delivery.noBallPenalty === 1) parts.push("no-ball");
  if (delivery.runsBat === 4) parts.push("FOUR");
  else if (delivery.runsBat === 6) parts.push("SIX");
  else if (delivery.runsBat > 0) parts.push(`${delivery.runsBat} run(s) off the bat`);
  if (delivery.byeRuns > 0) parts.push(`${delivery.byeRuns} bye(s)`);
  if (delivery.legByeRuns > 0) parts.push(`${delivery.legByeRuns} leg bye(s)`);
  if (delivery.wicketType !== null) {
    const out = delivery.playerOutId === null ? "a batter" : (names.nameOf(delivery.playerOutId) ?? "a batter");
    parts.push(`WICKET: ${out} ${WICKET_WORDS[delivery.wicketType]}`);
  }
  return parts.length === 0 ? "dot ball, no run" : parts.join("; ");
}

export function describeDelivery(delivery: Delivery, names: PlayerNames): string {
  const bowler = names.nameOf(delivery.bowlerId) ?? "the bowler";
  const striker = names.nameOf(delivery.strikerId) ?? "the batter";
  const ballNumber = `${delivery.over}.${(delivery.legalBallsAfter - (delivery.widePenalty === 0 && delivery.noBallPenalty === 0 ? 1 : 0)) % 6 + 1}`;
  return `${ballNumber} ${bowler} to ${striker}, ${deliveryOutcome(delivery, names)}`;
}

const SYSTEM = [
  "You are a T20 cricket commentator for a live match centre.",
  "Write exactly ONE vivid line of ball-by-ball commentary (at most 25 words) for the delivery described.",
  "Use only the facts given. Never invent a number, a score, a player, a shot, a fielder or a ground detail that is not given.",
  "Only use numbers that appear in the facts. Do not use emojis, hashtags or quotation marks.",
  "Return JSON with the single field `line`.",
].join("\n");

export function buildCommentaryRequest(delivery: Delivery, names: PlayerNames): AiRequest<z.infer<typeof commentaryOutputSchema>> {
  const prompt = [
    `Delivery: ${describeDelivery(delivery, names)}`,
    `Innings: ${delivery.innings}`,
    `Score after this ball: ${delivery.runsAfter}/${delivery.wicketsAfter} after ${oversText(delivery.legalBallsAfter)} overs`,
  ].join("\n");
  return { task: "commentary", system: SYSTEM, prompt, schema: commentaryOutputSchema, maxTokens: 2_000, effort: "low" };
}

/** One clean line: whitespace collapsed, quotes trimmed, at most COMMENTARY_MAX_CHARS. Null when nothing is left. */
export function cleanCommentaryLine(raw: string): string | null {
  const text = raw
    .replace(/[\u0000-\u001F\u007F-\u009F]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^["'“”]+|["'“”]+$/g, "")
    .trim();
  if (text.length === 0) return null;
  const chars = [...text];
  return chars.length <= COMMENTARY_MAX_CHARS ? text : `${chars.slice(0, COMMENTARY_MAX_CHARS - 1).join("").trimEnd()}…`;
}
