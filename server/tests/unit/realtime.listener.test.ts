import { describe, expect, it } from "vitest";
import { parseBallNotification, startBallNotificationListenerFromEnv } from "../../src/modules/realtime/realtime.listener.js";
import { ballNotificationPayload } from "../../src/modules/simulator/simulator.repository.js";

describe("parseBallNotification", () => {
  it("accepts exactly the repository's payload", () => {
    expect(parseBallNotification(ballNotificationPayload("demo", 123))).toEqual({
      ok: true,
      notification: { matchId: "demo", seq: 123 },
    });
  });

  it.each<[string, string | undefined, RegExp]>([
    ["a missing payload", undefined, /empty/],
    ["an empty payload", "", /empty/],
    ["invalid JSON", "{not json", /not JSON/],
    ["a plain string", "marker:123", /not JSON/],
    ["a JSON array", '["demo", 1]', /does not match/],
    ["JSON null", "null", /does not match/],
    ["an empty matchId", '{"matchId":"","seq":1}', /does not match/],
    ["a numeric matchId", '{"matchId":7,"seq":1}', /does not match/],
    ["seq 0", '{"matchId":"demo","seq":0}', /does not match/],
    ["a negative seq", '{"matchId":"demo","seq":-3}', /does not match/],
    ["a fractional seq", '{"matchId":"demo","seq":1.5}', /does not match/],
    ["a string seq", '{"matchId":"demo","seq":"2"}', /does not match/],
    ["a seq above INT4", `{"matchId":"demo","seq":${2 ** 31}}`, /does not match/],
    ["a missing seq", '{"matchId":"demo"}', /does not match/],
    ["an extra field", '{"matchId":"demo","seq":1,"runs":4}', /does not match/],
  ])("rejects %s without throwing", (_label, payload, reason) => {
    const result = parseBallNotification(payload);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(reason);
  });
});

describe("startBallNotificationListenerFromEnv", () => {
  it.each([
    ["missing", undefined],
    ["pooled", "postgresql://user:secret@ep-x-1234-pooler.eu-central-1.aws.neon.tech/db?sslmode=require"],
  ])("logs a clear error, never the URL, and returns null for a %s URL", (_label, url) => {
    const lines: string[] = [];
    const listener = startBallNotificationListenerFromEnv({
      directDatabaseUrl: url,
      onNotification: () => {},
      log: (line) => lines.push(line),
    });
    expect(listener).toBeNull();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/ERROR: DIRECT_DATABASE_URL .*NOT started; the HTTP server keeps running/);
    expect(lines[0]).not.toContain("secret");
    expect(lines[0]).not.toContain("neon.tech");
  });
});
