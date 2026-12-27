import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CHAT_NOTIFICATION_CHANNEL, type ChatDatabase, chatPayloadUpperBound, createChatRepository, DUPLICATE_WINDOW_SECONDS } from "../../src/modules/chat/chat.repository.js";
import { parseChatNotification } from "../../src/modules/realtime/realtime.listener.js";
import { chatEventSchema, toChatEvent } from "../../src/modules/realtime/realtime.messages.js";

/** Fake client: records each statement and answers the function call with `row`. */
function fakeDb(row: Record<string, unknown> | null) {
  const calls: { sql: string; values: unknown[] }[] = [];
  const db: ChatDatabase = {
    $queryRaw: async <T>(query: TemplateStringsArray, ...values: unknown[]) => {
      calls.push({ sql: query.join("$?").replace(/\s+/g, " ").trim(), values });
      return (row === null ? [] : [row]) as T;
    },
  };
  return { db, calls };
}

const send = (db: ChatDatabase, text = "Great shot") => createChatRepository(db).sendMessage({ matchId: "demo", user: { id: "u1", name: "Asha" }, text });

describe("chat repository: sendMessage is one statement", () => {
  it("makes exactly one call to krikbuzz_chat_send, with every value as a typed bind parameter", async () => {
    const t = fakeDb({ result_outcome: "created", result_seq: 42, result_created_at: new Date("2026-12-28T09:00:00.000Z") });
    const result = await send(t.db);
    expect(t.calls).toHaveLength(1);
    expect(t.calls[0]!.sql).toBe('SELECT * FROM "krikbuzz_chat_send"($?::text, $?::text, $?::text, $?::text, $?::text, $?::int)');
    const [matchId, userId, userName, text, id, window] = t.calls[0]!.values;
    expect([matchId, userId, userName, text, window]).toEqual(["demo", "u1", "Asha", "Great shot", DUPLICATE_WINDOW_SECONDS]);
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(t.calls[0]!.sql).not.toContain("Great shot");
    expect(result).toEqual({
      kind: "created",
      message: { id, matchId: "demo", seq: 42, text: "Great shot", createdAt: "2026-12-28T09:00:00.000Z", user: { id: "u1", name: "Asha" } },
    });
  });

  it.each(["match_not_found", "not_live", "duplicate"] as const)("maps the %s outcome", async (outcome) => {
    const t = fakeDb({ result_outcome: outcome, result_seq: null, result_created_at: null });
    expect(await send(t.db)).toEqual({ kind: outcome });
  });

  it("fails loudly on an unexpected result instead of inventing one", async () => {
    await expect(send(fakeDb(null).db)).rejects.toThrow(/returned 0 rows/);
    await expect(send(fakeDb({ result_outcome: "created", result_seq: null, result_created_at: null }).db)).rejects.toThrow(/without seq/);
    await expect(send(fakeDb({ result_outcome: "weird", result_seq: null, result_created_at: null }).db)).rejects.toThrow(/unknown outcome/);
  });

  it("refuses a message whose notification could exceed PostgreSQL's 8000-byte limit, before any database call", async () => {
    const t = fakeDb({ result_outcome: "created", result_seq: 1, result_created_at: new Date() });
    await expect(send(t.db, "\\u{1F600}".repeat(1_000) + "x".repeat(5_000))).rejects.toThrow(/payload too large/);
    expect(t.calls).toHaveLength(0);
    // The largest message the API allows (500 four-byte characters) fits comfortably.
    expect(chatPayloadUpperBound({ id: "x".repeat(36), matchId: "m".repeat(64), text: "😀".repeat(500), user: { id: "u".repeat(36), name: "😀".repeat(100) } })).toBeLessThan(4_000);
  });
});

describe("migration 20261229090000_add_chat_send_function (static checks of the SQL)", () => {
  const sql = readFileSync(new URL("../../prisma/migrations/20261229090000_add_chat_send_function/migration.sql", import.meta.url), "utf8");
  const body = sql.slice(sql.indexOf("AS $$"), sql.lastIndexOf("$$;"));
  const code = body.replace(/--.*$/gm, "");
  const at = (pattern: RegExp) => code.search(pattern);

  it("is additive: one CREATE FUNCTION and nothing else", () => {
    const statements = sql.replace(/--.*$/gm, "").replace(/\$\$[\s\S]*?\$\$/g, "$$body$$").split(";").map((s) => s.trim()).filter(Boolean);
    expect(statements).toHaveLength(1);
    expect(statements[0]).toMatch(/^CREATE FUNCTION "krikbuzz_chat_send"\(/);
    expect(sql).not.toMatch(/\b(DROP|ALTER|TRUNCATE|DELETE|UPDATE)\b/);
  });

  it("is VOLATILE PL/pgSQL without dynamic SQL", () => {
    expect(sql).toMatch(/LANGUAGE plpgsql\s+VOLATILE/);
    expect(code).not.toMatch(/\bEXECUTE\b/);
  });

  it("takes the advisory lock first, then checks, numbers, inserts and notifies as separate commands, in that order", () => {
    const order = [
      at(/pg_advisory_xact_lock\(hashtextextended\('krikbuzz_chat:' \|\| "p_match_id", 0\)\)/),
      at(/FROM "Match" m WHERE m."id" = "p_match_id"/),
      at(/v_status <> 'LIVE'/),
      at(/IF EXISTS \(\s*SELECT 1 FROM "ChatMessage"/),
      at(/COALESCE\(max\(c."seq"\), 0\) \+ 1 INTO v_seq/),
      at(/INSERT INTO "ChatMessage"/),
      at(new RegExp(`pg_notify\\(\\s*'${CHAT_NOTIFICATION_CHANNEL}'`)),
    ];
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it("never touches ball sequencing", () => {
    expect(code).not.toMatch(/"Ball"|"MatchState"/);
  });

  it("notifies the full message, with the same keys the listener validates", () => {
    for (const key of ["'id'", "'matchId'", "'seq'", "'text'", "'createdAt'", "'user'", "'name'"]) expect(code).toContain(key);
  });
});

describe("chat notifications and events", () => {
  const message = { id: "m1", matchId: "demo", seq: 3, text: "hi", createdAt: "2026-12-28T09:00:00.000Z", user: { id: "u1", name: "Asha" } };

  it("parses a valid payload, including PostgreSQL's json_build_object spacing", () => {
    expect(parseChatNotification(JSON.stringify(message))).toEqual({ ok: true, message });
    const pgStyle = `{"id" : "m1", "matchId" : "demo", "seq" : 3, "text" : "hi", "createdAt" : "2026-12-28T09:00:00.000Z", "user" : {"id" : "u1", "name" : "Asha"}}`;
    expect(parseChatNotification(pgStyle)).toEqual({ ok: true, message });
  });

  it("rejects anything else", () => {
    expect(parseChatNotification("")).toMatchObject({ ok: false });
    expect(parseChatNotification("{")).toMatchObject({ ok: false });
    expect(parseChatNotification(JSON.stringify({ ...message, user: { ...message.user, email: "x@y.z" } }))).toMatchObject({ ok: false });
    expect(parseChatNotification(JSON.stringify({ ...message, seq: 0 }))).toMatchObject({ ok: false });
  });

  it("builds a strict chat event without any private field", () => {
    expect(toChatEvent(message)).toEqual({ type: "chat", matchId: "demo", message });
    expect(() => chatEventSchema.parse({ type: "chat", matchId: "demo", message: { ...message, isApproved: true } })).toThrow();
  });
});
