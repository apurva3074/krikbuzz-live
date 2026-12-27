/**
 * PostgreSQL access for match chat, through an injected Prisma client.
 *
 * sendMessage is ONE statement, `SELECT * FROM "krikbuzz_chat_send"(...)`
 * (migration 20261229090000_add_chat_send_function), and so one round trip
 * and one transaction. The function:
 *   1. takes pg_advisory_xact_lock on this match's chat key: chat writes of
 *      one match are serialized across all instances (balls, predictions and
 *      other matches never wait for it);
 *   2. checks that the match exists and is LIVE;
 *   3. refuses the same user's identical text in this match within 30 s;
 *   4. assigns seq = the match's highest seq + 1 (gap-free, commit order);
 *   5. inserts the message;
 *   6. pg_notify('krikbuzz_chat', <the message>), delivered only on commit.
 * It is VOLATILE PL/pgSQL, so steps 2-4 each read a fresh snapshot taken
 * after the lock was granted (a single plain statement could not: its
 * snapshot would predate the wait). The unique key ("matchId", "seq") is the
 * final guard against duplicates. Every value is a bind parameter.
 *
 * Visibility: a message is shown unless it was moderated and rejected
 * (isModerated AND NOT isApproved). New messages are stored unmoderated.
 */
import { randomUUID } from "node:crypto";
import { Prisma } from "../../generated/prisma/client.js";
import type { ChatHistoryQuery } from "./chat.schemas.js";

/** Fixed channel; written literally in the krikbuzz_chat_send function. */
export const CHAT_NOTIFICATION_CHANNEL = "krikbuzz_chat";
/** PostgreSQL rejects NOTIFY payloads of 8000 bytes or more. */
export const MAX_CHAT_NOTIFICATION_BYTES = 7_999;
export const DUPLICATE_WINDOW_SECONDS = 30;

/** A chat message as clients see it: never the email, role or moderation flags. */
export interface ChatMessageView {
  id: string;
  matchId: string;
  seq: number;
  text: string;
  createdAt: string;
  user: { id: string; name: string };
}

export interface ChatHistoryPage {
  /** Ascending seq. */
  messages: ChatMessageView[];
  /** More messages exist beyond this page (older for latest/before, newer for after). */
  hasMore: boolean;
}

export type SendResult =
  | { kind: "created"; message: ChatMessageView }
  | { kind: "match_not_found" }
  | { kind: "not_live" }
  | { kind: "duplicate" };

/** The client calls the repository makes: tagged-template raw queries only (values are bind parameters). */
export interface ChatDatabase {
  $queryRaw<T = unknown>(query: TemplateStringsArray, ...values: unknown[]): Promise<T>;
}

interface MessageRow {
  id: string;
  matchId: string;
  seq: number;
  text: string;
  createdAt: Date;
  userId: string;
  userName: string;
}

interface SendRow {
  result_outcome: "created" | "match_not_found" | "not_live" | "duplicate";
  result_seq: number | null;
  result_created_at: Date | null;
}

export function toChatMessageView(row: MessageRow): ChatMessageView {
  return {
    id: row.id,
    matchId: row.matchId,
    seq: row.seq,
    text: row.text,
    createdAt: row.createdAt.toISOString(),
    user: { id: row.userId, name: row.userName },
  };
}

export function chatNotificationPayload(message: ChatMessageView): string {
  return JSON.stringify(message);
}

/** The largest payload this message could produce (a seq at INT4_MAX, the fixed-width timestamp). */
export function chatPayloadUpperBound(message: Omit<ChatMessageView, "seq" | "createdAt">): number {
  return Buffer.byteLength(chatNotificationPayload({ ...message, seq: 2_147_483_647, createdAt: "2026-01-01T00:00:00.000Z" }), "utf8");
}

export function createChatRepository(db: ChatDatabase) {
  async function sendMessage(params: { matchId: string; user: { id: string; name: string }; text: string }): Promise<SendResult> {
    const { matchId, user, text } = params;
    const id = randomUUID();
    // pg_notify would fail the statement past 8000 bytes: refuse before any database work.
    if (chatPayloadUpperBound({ id, matchId, text, user }) > MAX_CHAT_NOTIFICATION_BYTES) {
      throw new Error("chat notification payload too large");
    }
    const rows = await db.$queryRaw<SendRow[]>`
      SELECT * FROM "krikbuzz_chat_send"(${matchId}::text, ${user.id}::text, ${user.name}::text, ${text}::text, ${id}::text, ${DUPLICATE_WINDOW_SECONDS}::int)`;
    const row = rows[0];
    if (rows.length !== 1 || row === undefined) throw new Error(`krikbuzz_chat_send returned ${rows.length} rows`);
    switch (row.result_outcome) {
      case "created":
        if (row.result_seq === null || row.result_created_at === null) throw new Error("krikbuzz_chat_send created a message without seq or time");
        return { kind: "created", message: toChatMessageView({ id, matchId, seq: row.result_seq, text, createdAt: row.result_created_at, userId: user.id, userName: user.name }) };
      case "match_not_found":
      case "not_live":
      case "duplicate":
        return { kind: row.result_outcome };
      default:
        throw new Error(`krikbuzz_chat_send returned an unknown outcome`);
    }
  }

  /** Visible messages, ascending seq; null for an unknown match. */
  async function loadHistory(matchId: string, query: ChatHistoryQuery): Promise<ChatHistoryPage | null> {
    const exists = await db.$queryRaw<{ id: string }[]>`SELECT m."id" FROM "Match" m WHERE m."id" = ${matchId}`;
    if (exists.length === 0) return null;
    const take = query.limit + 1; // one extra row tells whether there is more
    const select = Prisma.sql`
      SELECT c."id", c."matchId", c."seq", c."text", c."createdAt", u."id" AS "userId", u."name" AS "userName"
      FROM "ChatMessage" c JOIN "User" u ON u."id" = c."userId"
      WHERE c."matchId" = ${matchId} AND NOT (c."isModerated" AND NOT c."isApproved")`;
    let rows: MessageRow[];
    if (query.kind === "after") {
      rows = await db.$queryRaw<MessageRow[]>`${select} AND c."seq" > ${query.seq} ORDER BY c."seq" ASC LIMIT ${take}`;
    } else {
      const bound = query.kind === "before" ? Prisma.sql`AND c."seq" < ${query.seq}` : Prisma.empty;
      rows = (await db.$queryRaw<MessageRow[]>`${select} ${bound} ORDER BY c."seq" DESC LIMIT ${take}`).reverse();
    }
    const hasMore = rows.length > query.limit;
    if (hasMore) {
      if (query.kind === "after") rows = rows.slice(0, query.limit);
      else rows = rows.slice(rows.length - query.limit);
    }
    return { messages: rows.map(toChatMessageView), hasMore };
  }

  return { sendMessage, loadHistory };
}

export type ChatRepository = ReturnType<typeof createChatRepository>;
