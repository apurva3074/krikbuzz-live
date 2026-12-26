/**
 * 50-client WebSocket load test (docs/load-test.md). Talks to the server only
 * through its public HTTP and WebSocket endpoints: it never connects to
 * PostgreSQL and never writes anything (it opens anonymous subscriptions and
 * reads GET /api/matches/:id/balls). It never changes any server limit.
 *
 *   LOADTEST_ALLOWED_HOSTS=krikbuzz-test.onrender.com \
 *     npm run loadtest:ws -- --base-url https://krikbuzz-test.onrender.com
 *
 * Refuses to run unless the base URL's hostname is listed in
 * LOADTEST_ALLOWED_HOSTS. Exit codes: 0 passed, 1 failed, 2 usage/refused.
 *
 * Run: connect `--clients` (50) anonymous clients to the same match
 * (`--match`, default "demo") from this machine; at `--disconnect-at` (20 s)
 * close `--reconnect-clients` (10) of them, wait `--offline` (10 s) and
 * reconnect each with since = the last seq it applied; stop at `--duration`
 * (60 s) and close everything. Every received ball seq is checked per
 * connection (no gap, no duplicate, ascending; a reconnect must replay
 * exactly what it missed, then `resumed`), and the spread between the first
 * and the last client receiving the same live ball is measured.
 */
import { performance } from "node:perf_hooks";
import WebSocket from "ws";
import {
  type LoadTestOptions,
  LoadTestUsageError,
  percentile,
  resolveOptions,
  SequenceTracker,
  SpreadTracker,
  type Violation,
  wsUrl,
} from "./ws-load-test.lib.js";

interface Session {
  ws: WebSocket;
  tracker: SequenceTracker;
  since: number | null;
  openedAt: number;
  liveAt: number | null;
  /** Set before the script closes it on purpose. */
  closingOnPurpose: boolean;
  closed: Promise<{ code: number; reason: string }>;
  closeResult: { code: number; reason: string } | null;
}

interface Client {
  id: number;
  sessions: Session[];
}

const now = () => performance.now();
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function open(options: LoadTestOptions, since: number | null, spread: SpreadTracker): Promise<Session> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl(options.baseUrl, options.matchId, since), options.origin ? { origin: options.origin } : {});
    const tracker = new SequenceTracker(since);
    let resolveClosed!: (value: { code: number; reason: string }) => void;
    const session: Session = {
      ws,
      tracker,
      since,
      openedAt: now(),
      liveAt: null,
      closingOnPurpose: false,
      closed: new Promise((r) => (resolveClosed = r)),
      closeResult: null,
    };
    ws.on("message", (data) => {
      const at = now();
      let message: unknown;
      try {
        message = JSON.parse(data.toString());
      } catch {
        tracker.violations.push({ kind: "protocol", detail: "malformed JSON" });
        return;
      }
      const wasLive = tracker.live;
      const liveSeq = tracker.onMessage(message);
      if (!wasLive && tracker.live) session.liveAt = at;
      if (liveSeq !== null) spread.record(liveSeq, at);
    });
    ws.on("close", (code, reason) => {
      session.closeResult = { code, reason: reason.toString() };
      resolveClosed(session.closeResult);
    });
    ws.on("error", () => {}); // reported through close / unexpected-response
    ws.once("open", () => resolve(session));
    ws.once("unexpected-response", (_req, res) => {
      reject(new Error(`upgrade refused with HTTP ${res.statusCode}${res.headers["retry-after"] ? ` (Retry-After ${res.headers["retry-after"]})` : ""}`));
      ws.terminate();
    });
  });
}

async function waitFor(predicate: () => boolean, timeoutMs: number): Promise<boolean> {
  const deadline = now() + timeoutMs;
  while (!predicate()) {
    if (now() > deadline) return false;
    await sleep(20);
  }
  return true;
}

async function closeOnPurpose(session: Session): Promise<void> {
  session.closingOnPurpose = true;
  if (session.ws.readyState === WebSocket.OPEN || session.ws.readyState === WebSocket.CONNECTING) session.ws.close(1000, "load test");
  await Promise.race([session.closed, sleep(5_000)]);
  if (session.closeResult === null) session.ws.terminate();
}

/** Every ball the server has after `since`, through the public REST endpoint (read-only). */
async function restHistory(options: LoadTestOptions, since: number): Promise<number[]> {
  const url = new URL(`/api/matches/${encodeURIComponent(options.matchId)}/balls`, options.baseUrl);
  url.searchParams.set("since", String(since));
  const res = await fetch(url);
  if (!res.ok) throw new Error(`GET ${url.pathname} answered HTTP ${res.status}`);
  const body = (await res.json()) as { balls: { seq: number }[] };
  return body.balls.map((b) => b.seq);
}

async function run(options: LoadTestOptions): Promise<boolean> {
  const failures: string[] = [];
  const spread = new SpreadTracker();
  const clients: Client[] = [];
  const log = (line: string) => console.log(`[loadtest] ${line}`);

  log(`target ${options.baseUrl.origin}, match "${options.matchId}", ${options.clients} anonymous clients, ${options.durationSeconds} s`);

  // 1. Connect every client, gently ramped.
  const connectStartedAt = now();
  const results = await Promise.allSettled(
    Array.from({ length: options.clients }, async (_, id) => {
      await sleep(id * options.rampMs);
      const session = await open(options, null, spread);
      clients.push({ id, sessions: [session] });
    }),
  );
  const refused = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
  for (const r of refused) failures.push(`initial connection failed: ${(r.reason as Error).message}`);
  const allLive = await waitFor(() => clients.every((c) => c.sessions[0]!.tracker.live), 30_000);
  if (!allLive) failures.push("not every client received its snapshot (ready) within 30 s");
  clients.sort((a, b) => a.id - b.id);
  const readyLatencies = clients.map((c) => c.sessions[0]!).filter((s) => s.liveAt !== null).map((s) => s.liveAt! - s.openedAt);
  log(`${clients.length}/${options.clients} connected in ${Math.round(now() - connectStartedAt)} ms`);

  const startedAt = now();
  const reconnecting = clients.slice(0, options.reconnectClients);
  const reconnectReport: { id: number; since: number; replayed: number; resumed: boolean }[] = [];

  // 2. Mid-run: disconnect some clients, then reconnect them with since.
  if (reconnecting.length > 0) {
    await sleep(Math.max(0, startedAt + options.disconnectAtSeconds * 1_000 - now()));
    const cursors = new Map<number, number>();
    await Promise.all(
      reconnecting.map(async (client) => {
        const session = client.sessions.at(-1)!;
        await closeOnPurpose(session);
        cursors.set(client.id, session.tracker.cursor ?? 0);
      }),
    );
    log(`disconnected ${reconnecting.length} clients; reconnecting in ${options.offlineSeconds} s`);
    await sleep(options.offlineSeconds * 1_000);
    await Promise.all(
      reconnecting.map(async (client) => {
        const since = cursors.get(client.id)!;
        try {
          client.sessions.push(await open(options, since, spread));
        } catch (error) {
          failures.push(`client ${client.id} could not reconnect: ${(error as Error).message}`);
        }
      }),
    );
    const resumedInTime = await waitFor(() => reconnecting.every((c) => c.sessions.length === 2 && c.sessions[1]!.tracker.live), 30_000);
    if (!resumedInTime) failures.push("not every reconnected client received resumed within 30 s");
    for (const client of reconnecting) {
      const again = client.sessions[1];
      if (again === undefined) continue;
      const since = again.since!;
      const through = again.tracker.replayedThroughSeq;
      // The balls it missed while offline, all replayed before `resumed` (gaps or duplicates are violations).
      reconnectReport.push({ id: client.id, since, replayed: through === null ? 0 : through - since, resumed: through !== null });
    }
    log(`reconnected ${reconnectReport.filter((r) => r.resumed).length}/${reconnecting.length} clients with since`);
  }

  // 3. Run to the end, then close everything cleanly.
  await sleep(Math.max(0, startedAt + options.durationSeconds * 1_000 - now()));
  const stillOpen = clients.flatMap((c) => c.sessions).filter((s) => s.closeResult === null);
  await Promise.all(stillOpen.map(closeOnPurpose));

  // 4. Verify.
  const sessions = clients.flatMap((c) => c.sessions);
  for (const [index, session] of sessions.entries()) {
    for (const violation of session.tracker.violations) failures.push(`session ${index}: ${describeViolation(violation)}`);
    const result = session.closeResult;
    if (result !== null && !session.closingOnPurpose) failures.push(`session ${index} was closed by the server: ${result.code} ${result.reason}`);
  }
  // A reconnect must start exactly where its previous session stopped.
  for (const client of reconnecting) {
    const [first, again] = client.sessions;
    if (first && again && again.since !== first.tracker.cursor) {
      failures.push(`client ${client.id} reconnected with since ${again.since}, but had applied ${first.tracker.cursor}`);
    }
  }
  const totalBalls = new Set(sessions.flatMap((s) => s.tracker.seqs)).size;
  if (totalBalls === 0) failures.push("no ball was delivered during the run: is the simulator running on the target?");

  // Every seq any client saw must exist, contiguously, on the server.
  const starts = sessions.map((s) => s.tracker.startCursor).filter((c): c is number => c !== null);
  if (starts.length > 0) {
    try {
      const from = Math.min(...starts);
      const history = await restHistory(options, from);
      const known = new Set(history);
      const contiguous = history.every((seq, i) => seq === from + 1 + i);
      if (!contiguous) failures.push("the server's ball history (REST) is not contiguous");
      const unknown = sessions.flatMap((s) => s.tracker.seqs).filter((seq) => !known.has(seq));
      if (unknown.length > 0) failures.push(`${unknown.length} received seqs are not in the server's history`);
    } catch (error) {
      failures.push(`REST cross-check failed: ${(error as Error).message}`);
    }
  }

  // 5. Report.
  const liveSpreads = spread.spreads(2);
  const spreadsMs = liveSpreads.map((s) => s.spreadMs);
  const memory = process.memoryUsage();
  const usage = process.resourceUsage();
  const report = {
    target: options.baseUrl.origin,
    matchId: options.matchId,
    clients: { requested: options.clients, connected: clients.length, refused: refused.length },
    readyLatencyMs: { p50: round(percentile(readyLatencies, 50)), p95: round(percentile(readyLatencies, 95)), max: round(percentile(readyLatencies, 100)) },
    ballsObserved: totalBalls,
    deliverySpreadMs: {
      ballsMeasured: liveSpreads.length,
      max: round(percentile(spreadsMs, 100)),
      p95: round(percentile(spreadsMs, 95)),
      p50: round(percentile(spreadsMs, 50)),
      worstSeq: liveSpreads.reduce<{ seq: number; spreadMs: number } | null>((w, s) => (w === null || s.spreadMs > w.spreadMs ? s : w), null),
    },
    reconnects: reconnectReport,
    violations: sessions.reduce((n, s) => n + s.tracker.violations.length, 0),
    loadGenerator: { rssMb: Math.round(memory.rss / 1_048_576), cpuUserMs: Math.round(usage.userCPUTime / 1_000), cpuSystemMs: Math.round(usage.systemCPUTime / 1_000) },
    failures,
    passed: failures.length === 0,
  };
  console.log(JSON.stringify(report, null, 2));
  log(report.passed ? "PASSED" : `FAILED (${failures.length} problem(s))`);
  return report.passed;
}

const round = (value: number | null) => (value === null ? null : Math.round(value * 10) / 10);

function describeViolation(v: Violation): string {
  if (v.kind === "duplicate") return `duplicate ball ${v.seq} (cursor was ${v.cursor})`;
  if (v.kind === "gap") return `missing balls ${v.expected}..${v.got - 1} (got ${v.got})`;
  return `protocol: ${v.detail}`;
}

try {
  const options = resolveOptions(process.argv.slice(2), process.env.LOADTEST_ALLOWED_HOSTS);
  process.exitCode = (await run(options)) ? 0 : 1;
} catch (error) {
  if (error instanceof LoadTestUsageError) {
    console.error(`[loadtest] ${error.message}`);
    process.exitCode = 2;
  } else {
    console.error(`[loadtest] unexpected failure: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
