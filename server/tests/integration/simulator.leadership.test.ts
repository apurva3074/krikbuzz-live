import pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  type Leadership,
  type LeadershipTiming,
  type OnLeader,
  resolveDirectDatabaseUrl,
  SIMULATOR_LOCK_KEY,
  startLeadership,
  startSimulatorLeadership,
} from "../../src/modules/simulator/simulator.leadership.js";
import { assertSafeTestDatabase, readEnvFile } from "../support/test-db-guard.js";

/**
 * Advisory-lock leadership against the dedicated TEST database only.
 *
 * The direct (non-pooled) URL comes from DIRECT_DATABASE_URL in .env.test.
 * If that is not set, it is derived from the guarded test DATABASE_URL by
 * removing Neon's "-pooler" host suffix (test-only; production never derives
 * it). Either way the test-database guard is applied before connecting.
 */
vi.setConfig({ testTimeout: 60_000 });

const devEnv = readEnvFile(new URL("../../.env", import.meta.url));

function directTestUrl(): string {
  const configured = process.env.DIRECT_DATABASE_URL;
  let url = configured !== undefined && configured !== "" ? configured : undefined;
  if (url === undefined) {
    const pooled = new URL(process.env.DATABASE_URL!);
    pooled.hostname = pooled.hostname.replace("-pooler", "");
    url = pooled.toString();
  }
  assertSafeTestDatabase(url, [devEnv.DATABASE_URL, devEnv.DIRECT_DATABASE_URL]);
  const resolved = resolveDirectDatabaseUrl(url);
  if (!resolved.ok) throw new Error(`Test direct URL unusable: ${resolved.reason}`);
  return resolved.url;
}

const DIRECT_URL = directTestUrl();
/** Production timing, except quieter: tests use their own lock keys. */
let nextKey = SIMULATOR_LOCK_KEY - 10_000n;
let admin: pg.Client;
const running: Leadership[] = [];

interface Instance {
  leadership: Leadership;
  logs: string[];
  readonly state: Leadership["state"];
}

function start(name: string, lockKey: bigint, onLeader: OnLeader, timing?: Partial<LeadershipTiming>): Instance {
  const logs: string[] = [];
  const leadership = startLeadership({
    connectionString: DIRECT_URL,
    lockKey,
    name,
    onLeader,
    timing,
    log: (line) => logs.push(`${Date.now()} ${line}`),
  });
  running.push(leadership);
  return {
    leadership,
    logs,
    get state() {
      return leadership.state;
    },
  };
}

/** onLeader that records each run and waits for its signal. */
function recordingLeader() {
  const runs: { started: number; aborted?: number }[] = [];
  const onLeader: OnLeader = (signal) =>
    new Promise<void>((resolve) => {
      const run: { started: number; aborted?: number } = { started: Date.now() };
      runs.push(run);
      signal.addEventListener(
        "abort",
        () => {
          run.aborted = Date.now();
          resolve();
        },
        { once: true },
      );
    });
  return { runs, onLeader };
}

async function waitFor(predicate: () => boolean | Promise<boolean>, timeoutMs: number, what: string): Promise<number> {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    if (await predicate()) return Date.now() - startedAt;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`timed out after ${timeoutMs} ms waiting for ${what}`);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Backend pids holding the advisory lock `key` (pg_locks splits it in two halves). */
async function lockHolders(key: bigint): Promise<number[]> {
  const result = await admin.query<{ pid: number }>(
    `SELECT pid FROM pg_locks
      WHERE locktype = 'advisory' AND granted AND objsubid = 1
        AND classid = $1::bigint::oid AND objid = $2::bigint::oid`,
    [(key >> 32n).toString(), (key & 0xffffffffn).toString()],
  );
  return result.rows.map((r) => r.pid);
}

beforeAll(async () => {
  admin = new pg.Client({ connectionString: DIRECT_URL, application_name: "krikbuzz-leadership-test-admin" });
  admin.on("error", () => {});
  await admin.connect();
});

afterEach(async () => {
  await Promise.all(running.splice(0).map((l) => l.stop()));
});

afterAll(async () => {
  await admin.end();
});

describe("leadership", () => {
  it("lets only one of two instances become leader", async () => {
    const key = nextKey++;
    const a = start("a", key, recordingLeader().onLeader);
    const b = start("b", key, recordingLeader().onLeader);

    await waitFor(() => a.state === "leader" || b.state === "leader", 15_000, "a leader");
    await sleep(1_500); // several retry rounds for the other instance
    const states = [a.state, b.state].sort();
    expect(states).toEqual(["leader", "waiting"]);
    expect(await lockHolders(key)).toHaveLength(1);
  });

  it("hands over within 1 s after a clean stop", async () => {
    const key = nextKey++;
    const a = start("a", key, recordingLeader().onLeader);
    await waitFor(() => a.state === "leader", 15_000, "a to lead");
    const b = start("b", key, recordingLeader().onLeader);
    await waitFor(() => b.state === "waiting", 15_000, "b to wait");

    await a.leadership.stop();
    expect(a.state).toBe("stopped");
    const takeoverMs = await waitFor(() => b.state === "leader", 5_000, "b to take over");
    expect(takeoverMs).toBeLessThan(1_000);
    expect(a.logs.some((l) => l.includes("lock released"))).toBe(true);
  });

  it("aborts the signal when the backend is terminated, then regains leadership", async () => {
    const key = nextKey++;
    const leader = recordingLeader();
    const a = start("a", key, leader.onLeader);
    await waitFor(() => leader.runs.length === 1, 15_000, "first onLeader");

    const [pid] = await lockHolders(key);
    expect(pid).toBeDefined();
    await admin.query("SELECT pg_terminate_backend($1)", [pid]);

    await waitFor(() => leader.runs[0]!.aborted !== undefined, 5_000, "the signal to abort");
    await waitFor(() => a.state === "leader" && leader.runs.length === 2, 15_000, "leadership to be regained");
    const holders = await lockHolders(key);
    expect(holders).toHaveLength(1);
    expect(holders[0]).not.toBe(pid);
    expect(a.logs.some((l) => l.includes("session lost"))).toBe(true);
  });

  it("loses the lock through idle_session_timeout when the leader's heartbeat stops", async () => {
    const key = nextKey++;
    const frozen = recordingLeader();
    // Heartbeat effectively off: the session goes idle like a frozen process.
    const a = start("frozen", key, frozen.onLeader, { heartbeatIntervalMs: 120_000 });
    await waitFor(() => a.state === "leader", 15_000, "the frozen instance to lead");
    const b = start("b", key, recordingLeader().onLeader);

    const takeoverMs = await waitFor(() => b.state === "leader", 20_000, "b to take over after the idle timeout");
    expect(takeoverMs).toBeGreaterThan(3_000); // not before the 6 s idle timeout could fire
    expect(frozen.runs[0]!.aborted).toBeDefined();
    expect(a.logs.some((l) => l.includes("session lost"))).toBe(true);
  });

  it("never starts a new onLeader before the previous one finished", async () => {
    const key = nextKey++;
    let active = 0;
    let maxActive = 0;
    const runs: { started: number; finished?: number }[] = [];
    // Keeps working for 3 s after its signal aborts (slow cleanup).
    const onLeader: OnLeader = async (signal) => {
      const run: { started: number; finished?: number } = { started: Date.now() };
      runs.push(run);
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
      await sleep(3_000);
      active -= 1;
      run.finished = Date.now();
    };
    const a = start("a", key, onLeader);
    await waitFor(() => runs.length === 1, 15_000, "first onLeader");

    await admin.query("SELECT pg_terminate_backend(pid) FROM unnest($1::int[]) AS pid", [await lockHolders(key)]);
    await waitFor(() => runs.length === 2, 20_000, "second onLeader");

    expect(maxActive).toBe(1);
    expect(runs[1]!.started).toBeGreaterThanOrEqual(runs[0]!.finished!);
    expect(a.logs.some((l) => l.includes("waiting for the previous onLeader to finish"))).toBe(true);
  });

  it("re-runs onLeader 1 s after it returns or throws while still leader", async () => {
    const key = nextKey++;
    const starts: number[] = [];
    const onLeader: OnLeader = async (signal) => {
      starts.push(Date.now());
      if (starts.length === 1) return; // returns while leader
      if (starts.length === 2) throw new Error("boom"); // throws while leader
      await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
    };
    const a = start("a", key, onLeader);
    await waitFor(() => starts.length === 3, 15_000, "three onLeader runs");

    expect(starts[1]! - starts[0]!).toBeGreaterThanOrEqual(950);
    expect(starts[2]! - starts[1]!).toBeGreaterThanOrEqual(950);
    expect(a.state).toBe("leader");
    expect(a.logs.some((l) => l.includes("onLeader returned while still leader"))).toBe(true);
    expect(a.logs.some((l) => l.includes("onLeader failed (Error)"))).toBe(true);
  });
});

describe("stop()", () => {
  it("stops a waiting instance, also when called twice, without disturbing the leader", async () => {
    const key = nextKey++;
    const a = start("a", key, recordingLeader().onLeader);
    await waitFor(() => a.state === "leader", 15_000, "a to lead");
    const b = start("b", key, recordingLeader().onLeader);
    await waitFor(() => b.state === "waiting", 15_000, "b to wait");

    const first = b.leadership.stop();
    const second = b.leadership.stop();
    expect(second).toBe(first);
    await Promise.all([first, second]);
    await b.leadership.stop();
    expect(b.state).toBe("stopped");
    expect(a.state).toBe("leader");
    expect(await lockHolders(key)).toHaveLength(1);
  });

  it("stops while connecting (unreachable database), promptly and idempotently", async () => {
    const logs: string[] = [];
    const leadership = startLeadership({
      connectionString: "postgresql://nobody:nothing@127.0.0.1:1/unreachable_test",
      onLeader: recordingLeader().onLeader,
      name: "unreachable",
      log: (line) => logs.push(line),
    });
    running.push(leadership);
    await waitFor(() => logs.some((l) => l.includes("retrying connection")), 10_000, "a failed connection attempt");
    expect(leadership.state).toBe("connecting");

    const startedAt = Date.now();
    await Promise.all([leadership.stop(), leadership.stop()]);
    expect(Date.now() - startedAt).toBeLessThan(2_000);
    expect(leadership.state).toBe("stopped");
  });

  it("waits a bounded time for onLeader, then unlocks and disconnects; a second call is harmless", async () => {
    const key = nextKey++;
    let finished = false;
    // Ignores its signal for 10 s.
    const stubborn: OnLeader = async () => {
      await sleep(10_000);
      finished = true;
    };
    const a = start("a", key, stubborn, { stopTimeoutMs: 1_000 });
    await waitFor(() => a.state === "leader", 15_000, "a to lead");

    const startedAt = Date.now();
    await a.leadership.stop();
    await a.leadership.stop();
    expect(Date.now() - startedAt).toBeLessThan(5_000);
    expect(finished).toBe(false);
    expect(a.state).toBe("stopped");
    expect(await lockHolders(key)).toEqual([]);
    expect(a.logs.some((l) => l.includes("did not finish within 1000 ms"))).toBe(true);
  });

  it("aborts the leader's signal on stop and waits for it to finish", async () => {
    const key = nextKey++;
    const leader = recordingLeader();
    const a = start("a", key, leader.onLeader);
    await waitFor(() => leader.runs.length === 1, 15_000, "onLeader");
    await a.leadership.stop();
    expect(leader.runs[0]!.aborted).toBeDefined();
    expect(a.logs.some((l) => l.includes("onLeader finished"))).toBe(true);
    expect(await lockHolders(key)).toEqual([]);
  });
});

describe("configuration", () => {
  it("rejects the pooled test DATABASE_URL and never connects", async () => {
    const pooled = process.env.DATABASE_URL!;
    expect(new URL(pooled).hostname).toContain("-pooler");
    const lines: string[] = [];
    const leadership = startSimulatorLeadership({
      directDatabaseUrl: pooled,
      onLeader: recordingLeader().onLeader,
      name: "pooled-check",
      log: (line) => lines.push(line),
    });
    expect(leadership).toBeNull();
    expect(lines.join("\n")).toMatch(/pooled host/);
    expect(lines.join("\n")).not.toContain(new URL(pooled).hostname);

    await sleep(500);
    const sessions = await admin.query("SELECT 1 FROM pg_stat_activity WHERE application_name = 'krikbuzz-leadership-pooled-check'");
    expect(sessions.rowCount).toBe(0);
  });
});
