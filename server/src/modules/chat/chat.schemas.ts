/**
 * Chat input rules (docs/api.md "Match chat"). Pure.
 *
 * A message is trimmed, its line breaks normalised to "\n", and then must be
 * 1 to CHAT_MAX_CHARS characters (Unicode code points), contain at most
 * CHAT_MAX_LINE_BREAKS line breaks, and no other control characters.
 * z.object() strips unknown keys: a client-supplied userId, name or seq never
 * reaches the service (the sender is always the authenticated user).
 */
import { z } from "zod";
import { AppError } from "../../errors/AppError.js";
import { INT4_MAX } from "../simulator/simulator.innings.js";

export const CHAT_MAX_CHARS = 500;
export const CHAT_MAX_LINE_BREAKS = 5;
export const CHAT_PAGE_DEFAULT = 50;
export const CHAT_PAGE_MAX = 100;

/** C0 controls other than "\n", DEL and the C1 controls. */
const FORBIDDEN_CONTROL = /[\u0000-\u0009\u000B-\u001F\u007F-\u009F]/u;

export function normalizeChatText(text: string): string {
  return text.replace(/\r\n?/g, "\n").trim();
}

export const sendChatSchema = z.object({
  text: z
    .string({ error: "text is required" })
    .transform(normalizeChatText)
    .refine((text) => text.length > 0, { error: "Message cannot be empty" })
    .refine((text) => [...text].length <= CHAT_MAX_CHARS, { error: `Message must be at most ${CHAT_MAX_CHARS} characters` })
    .refine((text) => (text.match(/\n/g)?.length ?? 0) <= CHAT_MAX_LINE_BREAKS, {
      error: `Message can have at most ${CHAT_MAX_LINE_BREAKS} line breaks`,
    })
    .refine((text) => !FORBIDDEN_CONTROL.test(text), { error: "Message contains unsupported control characters" }),
});

export type SendChatInput = z.infer<typeof sendChatSchema>;

export type ChatHistoryQuery =
  | { kind: "latest"; limit: number }
  | { kind: "before"; seq: number; limit: number }
  | { kind: "after"; seq: number; limit: number };

const invalid = (message: string) => new AppError(400, "VALIDATION_ERROR", message);

/** One decimal integer in [min, INT4_MAX], given at most once; undefined when absent. */
function readInteger(raw: unknown, name: string, min: number, max = INT4_MAX): number | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== "string" || !/^(0|[1-9][0-9]*)$/.test(raw)) throw invalid(`${name} must be given once, as an integer from ${min} to ${max}`);
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) throw invalid(`${name} must be given once, as an integer from ${min} to ${max}`);
  return value;
}

/** `?before=<seq>` (older), `?after=<seq>` (newer: recovery) or neither (latest); `limit` 1-100. */
export function parseChatHistoryQuery(query: Record<string, unknown>): ChatHistoryQuery {
  const before = readInteger(query.before, "before", 1);
  const after = readInteger(query.after, "after", 0);
  const limit = readInteger(query.limit, "limit", 1, CHAT_PAGE_MAX) ?? CHAT_PAGE_DEFAULT;
  if (before !== undefined && after !== undefined) throw invalid("Use either before or after, not both");
  if (before !== undefined) return { kind: "before", seq: before, limit };
  if (after !== undefined) return { kind: "after", seq: after, limit };
  return { kind: "latest", limit };
}
