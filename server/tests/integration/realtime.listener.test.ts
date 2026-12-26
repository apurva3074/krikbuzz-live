import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  type BallNotification,
  type BallNotificationListener,
  type ConnectedEvent,
  type ListenerOptions,
  startBallNotificationListener,
} from "../../src/modules/realtime/realtime.listener.js";
import { BALL_NOTIFICATION_CHANNEL, ballNotificationPayload } from "../../src/modules/simulator/simulator.repository.js";
import { directTestUrl } from "../support/direct-test-url.js";

/**
 * The ball notification listener against the dedicated TEST database
 * (guarded via directTestUrl). Notifications are sent from a separate admin
 * connection. A valid "marker" notification (unique matchId) proves the
 * listener has processed everything sent before it: one connection receives
 * notifications in commit order and callbacks run in order.
 */
vi.setConfig({ testTimeout: 60_000 });

const DIRECT_URL = directTestUrl();
const FAST = { reconnectBaseDelayMs: 100, reconnectMaxDelayMs: 400, keepaliveIntervalMs: 1_000, keepaliveTimeoutMs: 2_000 };
let admin: pg.Client;
const running: BallNotificationListener[] = [];

interface Instance {
  listener: BallNotificationListener;
  name: string;
  notifications: BallNotification[];
  connected: ConnectedEvent[];
  logs: string[];
}

function start(overrides: Partial<ListenerOptions> = {}): Instance {
  const name = `t${randomUUID().slice(0, 8)}`;
  const instance: Instance = { listener: undefined as never, name, notifications: [], connected: [], logs: [] };
  instance.listener = startBallNotificationListener({
    connectionString: DIRECT_URL,
    name,
    timing: FAST,
    onNotification: (n) => {
      instance.notifications.push(n);
    },
    onConnected: (event) => {
      instance.connected.push(event);
    },
    log: (line) => instance.logs.push(line),
    ...overrides,
  });
  running.push(instance.listener);
  return instance;
}

async function waitUntil(predicate: () => boolean | Promise<boolean>, what: string, timeoutMs = 20_000): Promise<void> {
  const startedAt = Date.now();
  while (!(await predicate())) {
    if (Date.now() - startedAt > timeoutMs) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

const notify = (payload: string) => admin.query("SELECT pg_notify($1, $2)", [BALL_NOTIFICATION_CHANNEL, payload]);

/** Sends a valid marker and waits until `instance` has handled it. */
async function sync(instance: Instance): Promise<string> {
  const matchId = `marker-${randomUUID()}`;
  await notify(ballNotificationPayload(matchId, 1));
  await waitUntil(() => instance.notifications.some((n) => n.matchId === matchId), "the marker");
  return matchId;
}

async function sessions(instance: Instance): Promise<number[]> {
  const result = await admin.query<{ pid: number }>("SELECT pid FROM pg_stat_activity WHERE application_name = $1", [
    `krikbuzz-ball-listener-${instance.name}`,
  ]);
  return result.rows.map((r) => r.pid);
}

async function terminate(instance: Instance): Promise<number> {
  const [pid] = await sessions(instance);
  expect(pid).toBeDefined();
  await admin.query("SELECT pg_terminate_backend($1)", [pid]);
  return pid!;
}

const withoutMarkers = (instance: Instance) => instance.notifications.filter((n) => !n.matchId.startsWith("marker-"));

beforeAll(async () => {
  admin = new pg.Client({ connectionString: DIRECT_URL, application_name: "krikbuzz-listener-test-admin" });
  admin.on("error", () => {});
  await admin.connect();
});

afterEach(async () => {
  await Promise.all(running.splice(0).map((l) => l.stop()));
});

afterAll(async () => {
  await admin.end();
});

describe("listening", () => {
  it("connects, registers LISTEN and signals readiness", async () => {
    const instance = start();
    await expect(instance.listener.ready).resolves.toBe(true);
    expect(instance.listener.state).toBe("listening");
    expect(instance.listener.isListening).toBe(true);
    expect(await sessions(instance)).toHaveLength(1);
    expect(instance.connected).toEqual([{ reconnect: false }]);
    await sync(instance); // LISTEN is really registered
  });

  it("reports a valid notification to the callback, exactly as sent", async () => {
    const instance = start();
    await instance.listener.ready;
    await notify(ballNotificationPayload("demo", 42));
    await sync(instance);
    expect(withoutMarkers(instance)).toEqual([{ matchId: "demo", seq: 42 }]);
  });

  it("ignores notifications that are not JSON, and keeps listening", async () => {
    const instance = start();
    await instance.listener.ready;
    await notify("{not json");
    await notify("");
    await sync(instance);
    expect(withoutMarkers(instance)).toEqual([]);
    expect(instance.logs.filter((l) => l.includes("ignored malformed notification")).length).toBe(2);
    expect(instance.listener.isListening).toBe(true);
  });

  it("ignores payloads that do not match {matchId, seq}", async () => {
    const instance = start();
    await instance.listener.ready;
    for (const payload of [
      '{"matchId":"","seq":1}',
      '{"matchId":"demo","seq":0}',
      '{"matchId":"demo","seq":1.5}',
      '{"matchId":"demo","seq":"2"}',
      '{"matchId":"demo","seq":3,"extra":true}',
      '["demo",4]',
    ]) {
      await notify(payload);
    }
    await notify(ballNotificationPayload("demo", 5));
    await sync(instance);
    expect(withoutMarkers(instance)).toEqual([{ matchId: "demo", seq: 5 }]);
    expect(instance.logs.filter((l) => l.includes("does not match {matchId, seq}")).length).toBe(6);
  });
});

describe("reconnection and catch-up", () => {
  it("reconnects after the connection is terminated, re-registers LISTEN and requests catch-up", async () => {
    const instance = start();
    await instance.listener.ready;
    const oldPid = await terminate(instance);

    await waitUntil(() => instance.connected.length === 2, "the reconnection");
    expect(instance.connected).toEqual([{ reconnect: false }, { reconnect: true }]);
    expect(instance.logs.some((l) => l.includes("connection lost"))).toBe(true);
    const pids = await sessions(instance);
    expect(pids).toHaveLength(1);
    expect(pids[0]).not.toBe(oldPid);

    // LISTEN is active again on the new connection.
    await notify(ballNotificationPayload("demo", 7));
    await sync(instance);
    expect(withoutMarkers(instance)).toEqual([{ matchId: "demo", seq: 7 }]);
  });

  it("never holds more than one connection across repeated reconnections", async () => {
    const instance = start();
    await instance.listener.ready;
    for (let cycle = 1; cycle <= 3; cycle += 1) {
      await terminate(instance);
      await waitUntil(async () => {
        expect((await sessions(instance)).length).toBeLessThanOrEqual(1); // sampled throughout
        return instance.connected.length === cycle + 1 && instance.listener.isListening;
      }, `reconnection ${cycle}`);
      expect(await sessions(instance)).toHaveLength(1);
    }
    expect(instance.connected.map((c) => c.reconnect)).toEqual([false, true, true, true]);
  });
});

describe("stopping", () => {
  it("closes the connection and does not reconnect afterwards", async () => {
    const instance = start();
    await instance.listener.ready;
    // Callbacks queued but not yet started when stop() is called never start.
    await waitUntil(() => instance.connected.length === 1, "the initial callback");
    await instance.listener.stop();

    expect(instance.listener.state).toBe("stopped");
    expect(instance.listener.isListening).toBe(false);
    await waitUntil(async () => (await sessions(instance)).length === 0, "the connection to close");
    // Proving an absence: wait past the longest configured reconnect delay (400 ms).
    await new Promise((resolve) => setTimeout(resolve, 800));
    expect(await sessions(instance)).toEqual([]);
    expect(instance.connected).toHaveLength(1);
  });

  it("stops promptly while connection attempts keep failing (unreachable database)", async () => {
    const instance = start({
      connectionString: "postgresql://nobody:nothing@127.0.0.1:1/unreachable_test",
      timing: { ...FAST, reconnectBaseDelayMs: 5_000 },
    });
    await waitUntil(() => instance.logs.some((l) => l.includes("retrying in")), "a failed attempt");
    expect(instance.listener.state).toBe("reconnecting");

    const startedAt = Date.now();
    await instance.listener.stop();
    expect(Date.now() - startedAt).toBeLessThan(1_000);
    expect(instance.listener.state).toBe("stopped");
    await expect(instance.listener.ready).resolves.toBe(false);
    expect(instance.connected).toEqual([]);
  });

  it("stops while the first connection is still being established", async () => {
    const instance = start();
    const stopped = instance.listener.stop(); // immediately, mid-connect
    await stopped;
    expect(instance.listener.state).toBe("stopped");
    await expect(instance.listener.ready).resolves.toBe(false);
    await waitUntil(async () => (await sessions(instance)).length === 0, "no session");
    expect(instance.connected).toEqual([]);
  });

  it("stops while waiting to reconnect after a lost connection", async () => {
    const instance = start({ timing: { ...FAST, reconnectBaseDelayMs: 10_000 } });
    await instance.listener.ready;
    await terminate(instance);
    await waitUntil(() => instance.listener.state === "reconnecting", "the reconnect wait");

    const startedAt = Date.now();
    await instance.listener.stop();
    expect(Date.now() - startedAt).toBeLessThan(1_000);
    expect(await sessions(instance)).toEqual([]);
    expect(instance.connected).toEqual([{ reconnect: false }]);
  });

  it("is idempotent", async () => {
    const instance = start();
    await instance.listener.ready;
    const first = instance.listener.stop();
    const second = instance.listener.stop();
    expect(second).toBe(first);
    await Promise.all([first, second]);
    await instance.listener.stop();
    expect(instance.listener.state).toBe("stopped");
  });
});

describe("callbacks", () => {
  it("keeps listening when the notification callback throws", async () => {
    let calls = 0;
    const instance = start({
      onNotification: (n) => {
        calls += 1;
        instance.notifications.push(n);
        if (calls === 1) throw new Error("consumer bug");
      },
    });
    await instance.listener.ready;
    await notify(ballNotificationPayload("demo", 1));
    await notify(ballNotificationPayload("demo", 2));
    await sync(instance);

    expect(withoutMarkers(instance)).toEqual([
      { matchId: "demo", seq: 1 },
      { matchId: "demo", seq: 2 },
    ]);
    expect(instance.logs.some((l) => l.includes("onNotification callback failed (Error)"))).toBe(true);
    expect(instance.listener.isListening).toBe(true);
  });

  it("keeps listening when the catch-up callback throws", async () => {
    const instance = start({
      onConnected: () => {
        throw new Error("catch-up bug");
      },
    });
    await instance.listener.ready;
    await sync(instance);
    expect(instance.logs.some((l) => l.includes("onConnected callback failed (Error)"))).toBe(true);
    expect(instance.listener.isListening).toBe(true);
  });

  it("runs callbacks one at a time, in arrival order, including catch-up after a reconnect", async () => {
    let active = 0;
    let maxActive = 0;
    const timeline: string[] = [];
    const slow = async (label: string, ms: number) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      timeline.push(`start ${label}`);
      await new Promise((resolve) => setTimeout(resolve, ms));
      timeline.push(`end ${label}`);
      active -= 1;
    };
    const instance = start({
      onNotification: async (n) => {
        await slow(`${n.matchId}#${n.seq}`, n.matchId === "slow" ? 1_500 : 30);
        instance.notifications.push(n);
      },
      onConnected: async (event) => {
        await slow(event.reconnect ? "catch-up" : "initial", 30);
        instance.connected.push(event);
      },
    });
    await instance.listener.ready;
    await waitUntil(() => instance.connected.length === 1, "the initial callback");

    for (let seq = 1; seq <= 4; seq += 1) await notify(ballNotificationPayload("demo", seq));
    await notify(ballNotificationPayload("slow", 1));
    await waitUntil(() => timeline.includes("start slow#1"), "the slow callback to start");
    await terminate(instance); // reconnects while the slow callback is still running
    await waitUntil(() => instance.connected.length === 2, "catch-up after the reconnect");

    expect(maxActive).toBe(1);
    expect(withoutMarkers(instance).map((n) => `${n.matchId}#${n.seq}`)).toEqual(["demo#1", "demo#2", "demo#3", "demo#4", "slow#1"]);
    // The catch-up callback waited for the in-flight notification callback.
    expect(timeline.indexOf("start catch-up")).toBeGreaterThan(timeline.indexOf("end slow#1"));
  });
});
