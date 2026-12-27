import { describe, expect, it } from "vitest";
import { AppError } from "../../src/errors/AppError.js";
import { CHAT_MAX_CHARS, normalizeChatText, parseChatHistoryQuery, sendChatSchema } from "../../src/modules/chat/chat.schemas.js";

const parse = (body: unknown) => sendChatSchema.safeParse(body);
const errorOf = (body: unknown) => {
  const r = parse(body);
  return r.success ? null : r.error.issues[0]!.message;
};

describe("sendChatSchema", () => {
  it("trims, normalises line breaks and strips unknown fields (a client userId never passes)", () => {
    const r = parse({ text: "  Great shot!\r\nWhat a six\r  ", userId: "someone-else", name: "Admin", seq: 1 });
    expect(r.success && r.data).toEqual({ text: "Great shot!\nWhat a six" });
  });

  it.each([
    ["missing", {}, "text is required"],
    ["not a string", { text: 42 }, "text is required"],
    ["empty", { text: "" }, "Message cannot be empty"],
    ["whitespace only", { text: " \n\t " }, "Message cannot be empty"],
    ["501 characters", { text: "a".repeat(CHAT_MAX_CHARS + 1) }, "Message must be at most 500 characters"],
    ["6 line breaks", { text: "a\nb\nc\nd\ne\nf\ng" }, "Message can have at most 5 line breaks"],
    ["a tab", { text: "a\tb" }, "Message contains unsupported control characters"],
    ["a NUL", { text: "a\u0000b" }, "Message contains unsupported control characters"],
    ["a C1 control", { text: "a\u0085b" }, "Message contains unsupported control characters"],
  ])("rejects %s", (_label, body, message) => {
    expect(errorOf(body)).toBe(message);
  });

  it("counts characters as code points: 500 emoji are allowed, 501 are not", () => {
    expect(parse({ text: "😀".repeat(500) }).success).toBe(true);
    expect(parse({ text: "😀".repeat(501) }).success).toBe(false);
  });

  it("allows exactly 5 line breaks and keeps HTML as plain text", () => {
    expect(parse({ text: "a\nb\nc\nd\ne\nf" }).success).toBe(true);
    expect(parse({ text: "<script>alert(1)</script>" })).toMatchObject({ success: true, data: { text: "<script>alert(1)</script>" } });
  });

  it("normalizeChatText", () => {
    expect(normalizeChatText("\r\n a \r\n")).toBe("a");
  });
});

describe("parseChatHistoryQuery", () => {
  it("defaults to the latest 50", () => {
    expect(parseChatHistoryQuery({})).toEqual({ kind: "latest", limit: 50 });
  });

  it("reads before, after and limit", () => {
    expect(parseChatHistoryQuery({ before: "20", limit: "10" })).toEqual({ kind: "before", seq: 20, limit: 10 });
    expect(parseChatHistoryQuery({ after: "0" })).toEqual({ kind: "after", seq: 0, limit: 50 });
    expect(parseChatHistoryQuery({ after: "7", limit: "100" })).toEqual({ kind: "after", seq: 7, limit: 100 });
  });

  it.each([
    [{ before: "1", after: "2" }],
    [{ before: "0" }],
    [{ after: "-1" }],
    [{ after: "01" }],
    [{ after: "1.5" }],
    [{ after: ["1", "2"] }],
    [{ limit: "0" }],
    [{ limit: "101" }],
  ])("rejects %o with 400", (query) => {
    expect(() => parseChatHistoryQuery(query)).toThrow(AppError);
    try {
      parseChatHistoryQuery(query);
    } catch (error) {
      expect((error as AppError).status).toBe(400);
    }
  });
});
