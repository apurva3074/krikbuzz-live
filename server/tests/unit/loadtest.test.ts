import { describe, expect, it } from "vitest";
import {
  LoadTestUsageError,
  parseAllowlist,
  percentile,
  resolveOptions,
  SequenceTracker,
  SpreadTracker,
  wsUrl,
} from "../../loadtest/ws-load-test.lib.js";

/** The load test's pure logic only: no connection is ever opened here. */
const ALLOWED = "krikbuzz-test.onrender.com,localhost";
const base = ["--base-url", "https://krikbuzz-test.onrender.com"];

describe("load-test target allowlist", () => {
  it("refuses to run without LOADTEST_ALLOWED_HOSTS", () => {
    for (const raw of [undefined, "", " , "]) {
      expect(() => resolveOptions(base, raw)).toThrow(/LOADTEST_ALLOWED_HOSTS is not set/);
    }
  });

  it("refuses a host that is not listed, including look-alikes", () => {
    for (const url of ["https://krikbuzz.onrender.com", "https://krikbuzz-test.onrender.com.evil.com", "https://evil.com"]) {
      expect(() => resolveOptions(["--base-url", url], ALLOWED)).toThrow(/not in LOADTEST_ALLOWED_HOSTS/);
    }
  });

  it("accepts a listed host, case-insensitively", () => {
    expect(resolveOptions(["--base-url", "https://KRIKBUZZ-TEST.onrender.com"], ALLOWED).baseUrl.hostname).toBe("krikbuzz-test.onrender.com");
    expect(parseAllowlist(" A.example , b.example ")).toEqual(new Set(["a.example", "b.example"]));
  });

  it("refuses non-http URLs and URLs with credentials", () => {
    expect(() => resolveOptions(["--base-url", "postgresql://u:p@localhost/db"], ALLOWED)).toThrow(LoadTestUsageError);
    expect(() => resolveOptions(["--base-url", "https://u:p@localhost"], ALLOWED)).toThrow(/credentials/);
  });
});

describe("load-test options", () => {
  it("defaults to 50 clients for 60 s, 10 reconnecting after 20 s for 10 s, on the demo match", () => {
    expect(resolveOptions(base, ALLOWED)).toMatchObject({
      matchId: "demo",
      clients: 50,
      durationSeconds: 60,
      reconnectClients: 10,
      disconnectAtSeconds: 20,
      offlineSeconds: 10,
      origin: null,
    });
  });

  it("rejects unknown, repeated or inconsistent options", () => {
    expect(() => resolveOptions([...base, "--clientz", "5"], ALLOWED)).toThrow(/Unknown option/);
    expect(() => resolveOptions([...base, "--clients", "5", "--clients", "6"], ALLOWED)).toThrow(/more than once/);
    expect(() => resolveOptions([...base, "--clients", "5", "--reconnect-clients", "6"], ALLOWED)).toThrow(/cannot exceed/);
    expect(() => resolveOptions([...base, "--duration", "25"], ALLOWED)).toThrow(/must end before --duration/);
    expect(() => resolveOptions(["--base-url"], ALLOWED)).toThrow(/needs a value/);
  });

  it("builds ws(s) URLs with matchId and optional since", () => {
    expect(wsUrl(new URL("https://h.example"), "demo", null)).toBe("wss://h.example/ws?matchId=demo");
    expect(wsUrl(new URL("http://localhost:4000"), "demo", 12)).toBe("ws://localhost:4000/ws?matchId=demo&since=12");
  });
});

describe("SequenceTracker", () => {
  const ball = (seq: number) => ({ type: "ball", seq });

  it("accepts ready then consecutive balls, reporting them as live", () => {
    const t = new SequenceTracker(null);
    t.onMessage({ type: "ready", lastSeq: 10 });
    expect([11, 12, 13].map((seq) => t.onMessage(ball(seq)))).toEqual([11, 12, 13]);
    expect(t.violations).toEqual([]);
    expect(t.cursor).toBe(13);
  });

  it("flags duplicates and gaps", () => {
    const t = new SequenceTracker(null);
    t.onMessage({ type: "ready", lastSeq: 5 });
    t.onMessage(ball(6));
    t.onMessage(ball(6));
    t.onMessage(ball(9));
    expect(t.violations).toEqual([
      { kind: "duplicate", seq: 6, cursor: 6 },
      { kind: "gap", expected: 7, got: 9 },
    ]);
  });

  it("checks a reconnect: replayed balls are not live, resumed must match the cursor", () => {
    const t = new SequenceTracker(20);
    expect([21, 22, 23].map((seq) => t.onMessage(ball(seq)))).toEqual([null, null, null]); // replay
    t.onMessage({ type: "resumed", requestedSince: 20, replayedThroughSeq: 23 });
    expect(t.onMessage(ball(24))).toBe(24); // live
    expect(t.replayedThroughSeq).toBe(23);
    expect(t.violations).toEqual([]);
  });

  it("flags a resumed that does not match what was replayed", () => {
    const t = new SequenceTracker(20);
    t.onMessage(ball(21));
    t.onMessage({ type: "resumed", requestedSince: 20, replayedThroughSeq: 25 });
    expect(t.violations).toHaveLength(1);
    expect(t.violations[0]).toMatchObject({ kind: "protocol" });
  });

  it("flags a ready on a reconnect and unknown messages", () => {
    const t = new SequenceTracker(3);
    t.onMessage({ type: "ready", lastSeq: 3 });
    t.onMessage({ type: "chat" });
    expect(t.violations.map((v) => v.kind)).toEqual(["protocol", "protocol"]);
  });
});

describe("SpreadTracker and percentile", () => {
  it("measures first-to-last receive time per seq across clients", () => {
    const s = new SpreadTracker();
    s.record(1, 100);
    s.record(1, 130);
    s.record(1, 110);
    s.record(2, 200);
    expect(s.spreads(2)).toEqual([{ seq: 1, spreadMs: 30, clients: 3 }]);
    expect(s.spreads(1)).toHaveLength(2);
  });

  it("computes nearest-rank percentiles", () => {
    expect(percentile([], 50)).toBeNull();
    expect(percentile([5, 1, 3, 2, 4], 50)).toBe(3);
    expect(percentile([5, 1, 3, 2, 4], 100)).toBe(5);
  });
});
