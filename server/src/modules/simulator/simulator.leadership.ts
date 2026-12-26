/**
 * Simulator leadership: at most one process runs the simulator, decided by a
 * PostgreSQL session-level advisory lock held on one dedicated `pg` Client
 * (not a pool, not Prisma) over a DIRECT connection.
 *
 * Lifecycle: connecting -> waiting -> leader -> (loss) -> connecting ... and
 * stopping -> stopped. Every change is logged.
 *
 * - Each connection sets `idle_session_timeout`, so if this process freezes
 *   PostgreSQL closes the session and frees the lock.
 * - While waiting, `pg_try_advisory_lock` is retried every 250 ms (this also
 *   keeps the session from idling out).
 * - As leader, `SELECT 1` runs every 2 s with a 2 s timeout. A failed or late
 *   heartbeat, a connection error or end aborts leadership immediately: the
 *   client is discarded and a new one starts waiting.
 * - Leader work runs through `onLeader(signal)`. The signal aborts on loss or
 *   shutdown, and a new onLeader never starts before the previous returned.
 *
 * The lock does not fence a leader that froze and later wakes up: writes must
 * still be guarded by the repository's compare-and-update on lastSeq.
 */
import pg from "pg";

/**
 * The advisory lock key: the ASCII bytes of "KRKBZSIM" as a signed 64-bit
 * integer. Advisory locks are scoped to the current database, so the test
 * database never contends with development.
 */
export const SIMULATOR_LOCK_KEY = 0x4b524b425a53494dn;

export type LeadershipState = "connecting" | "waiting" | "leader" | "stopping" | "stopped";

export interface LeadershipTiming {
  /** Delay between pg_try_advisory_lock attempts while waiting. */
  acquireRetryMs: number;
  /** Interval between leader heartbeats. */
  heartbeatIntervalMs: number;
  /** A heartbeat slower than this counts as losing leadership. */
  heartbeatTimeoutMs: number;
  /** idle_session_timeout set on every new connection. */
  idleSessionTimeoutMs: number;
  /** Delay after a failed connection attempt. */
  reconnectDelayMs: number;
  /** Delay before re-running onLeader after it threw or returned. */
  leaderRestartDelayMs: number;
  /** How long stop() waits for onLeader to finish. */
  stopTimeoutMs: number;
  /** Timeout for establishing a connection. */
  connectTimeoutMs: number;
}

export const DEFAULT_LEADERSHIP_TIMING: Readonly<LeadershipTiming> = Object.freeze({
  acquireRetryMs: 250,
  heartbeatIntervalMs: 2_000,
  heartbeatTimeoutMs: 2_000,
  idleSessionTimeoutMs: 6_000,
  reconnectDelayMs: 1_000,
  leaderRestartDelayMs: 1_000,
  stopTimeoutMs: 5_000,
  connectTimeoutMs: 5_000,
});

export type OnLeader = (signal: AbortSignal) => Promise<void>;

export interface LeadershipOptions {
  /** A validated direct URL (see resolveDirectDatabaseUrl). Never logged. */
  connectionString: string;
  onLeader: OnLeader;
  lockKey?: bigint;
  log?: (message: string) => void;
  /** Overrides for tests; production uses DEFAULT_LEADERSHIP_TIMING. */
  timing?: Partial<LeadershipTiming>;
  /** Name shown in logs and pg_stat_activity.application_name. */
  name?: string;
}

export interface Leadership {
  readonly state: LeadershipState;
  /** Aborts leader work, waits for it (bounded), unlocks and disconnects. Idempotent. */
  stop(): Promise<void>;
}

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

export type DirectUrlResult = { ok: true; url: string } | { ok: false; reason: string };

/**
 * Checks DIRECT_DATABASE_URL without ever echoing it: it must be set, be a
 * postgres URL, and not point at a pooled host ("-pooler"), because a
 * session advisory lock needs one long-lived, non-multiplexed connection.
 */
export function resolveDirectDatabaseUrl(value: string | undefined): DirectUrlResult {
  if (value === undefined || value.trim() === "") {
    return { ok: false, reason: "DIRECT_DATABASE_URL is not set" };
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return { ok: false, reason: "DIRECT_DATABASE_URL is not a valid URL" };
  }
  if (url.protocol !== "postgresql:" && url.protocol !== "postgres:") {
    return { ok: false, reason: "DIRECT_DATABASE_URL must use the postgresql:// protocol" };
  }
  if (url.hostname.toLowerCase().includes("-pooler")) {
    return {
      ok: false,
      reason: 'DIRECT_DATABASE_URL points at a pooled host ("-pooler"); use the direct (non-pooled) endpoint',
    };
  }
  return { ok: true, url: value };
}

/**
 * Starts leadership from configuration, or logs a clear error and returns
 * null (without connecting) when DIRECT_DATABASE_URL is unusable. Never
 * throws, so the HTTP server keeps running either way.
 */
export function startSimulatorLeadership(options: Omit<LeadershipOptions, "connectionString"> & {
  directDatabaseUrl: string | undefined;
}): Leadership | null {
  const { directDatabaseUrl, ...rest } = options;
  const log = rest.log ?? console.log;
  const resolved = resolveDirectDatabaseUrl(directDatabaseUrl);
  if (!resolved.ok) {
    log(`[leadership] ERROR: ${resolved.reason}. Simulator leadership is NOT started; the HTTP server keeps running.`);
    return null;
  }
  return startLeadership({ ...rest, connectionString: resolved.url });
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Error name and code only; messages can contain host names. */
function describe(error: unknown): string {
  if (!(error instanceof Error)) return "unknown error";
  const code = (error as { code?: unknown }).code;
  return `${error.name}${typeof code === "string" ? ` (${code})` : ""}`;
}

/** Resolves after `ms`, or as soon as any signal aborts. */
function sleep(ms: number, ...signals: AbortSignal[]): Promise<void> {
  return new Promise((resolve) => {
    if (signals.some((s) => s.aborted)) return resolve();
    const done = () => {
      clearTimeout(timer);
      for (const s of signals) s.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    for (const s of signals) s.addEventListener("abort", done, { once: true });
  });
}

function untilAborted(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    signal.addEventListener("abort", () => resolve(), { once: true });
  });
}

function withTimeout<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${what} timed out after ${ms} ms`)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/** Waits for `promise` for at most `ms`; true if it settled in time. */
async function settlesWithin(promise: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
  });
  const settled = promise.then(
    () => true,
    () => true,
  );
  const result = await Promise.race([settled, timeout]);
  clearTimeout(timer);
  return result;
}

// ---------------------------------------------------------------------------
// Leadership
// ---------------------------------------------------------------------------

/** One connection attempt and everything tied to it. */
interface Session {
  client: pg.Client;
  /** Aborted when the session is lost or discarded; never reused. */
  lost: AbortController;
  holdsLock: boolean;
}

/** Starts the leadership loop immediately. */
export function startLeadership(options: LeadershipOptions): Leadership {
  const timing: LeadershipTiming = { ...DEFAULT_LEADERSHIP_TIMING, ...options.timing };
  const lockKey = (options.lockKey ?? SIMULATOR_LOCK_KEY).toString();
  const name = options.name ?? "simulator";
  const log = (message: string) => (options.log ?? console.log)(`[leadership:${name}] ${message}`);

  let state: LeadershipState = "connecting";
  let session: Session | null = null;
  const stopping = new AbortController();
  let leaderAbort: AbortController | null = null;
  /** Settles when the most recent onLeader loop has fully finished. */
  let work: Promise<void> = Promise.resolve();
  let stopPromise: Promise<void> | null = null;

  const setState = (next: LeadershipState, detail?: string) => {
    if (state === next) return;
    log(`${state} -> ${next}${detail ? ` (${detail})` : ""}`);
    state = next;
  };

  /** Aborts leadership and discards the session's client. Safe to call repeatedly. */
  function lose(s: Session, reason: string): void {
    if (s.lost.signal.aborted) return;
    s.lost.abort();
    if (!stopping.signal.aborted) log(`session lost: ${reason}`);
    s.holdsLock = false; // closing the session releases the lock server-side
    s.client.end().catch(() => {});
  }

  async function connect(): Promise<Session | null> {
    setState("connecting");
    const client = new pg.Client({
      connectionString: options.connectionString,
      connectionTimeoutMillis: timing.connectTimeoutMs,
      application_name: `krikbuzz-leadership-${name}`,
    });
    const s: Session = { client, lost: new AbortController(), holdsLock: false };
    // Attached before connecting: a dropped connection must never crash the process.
    client.on("error", (error) => lose(s, `connection error: ${describe(error)}`));
    client.on("end", () => lose(s, "connection ended"));
    session = s;
    try {
      await client.connect();
      // SET cannot take parameters; the value is a validated integer.
      await client.query(`SET idle_session_timeout = ${Math.trunc(timing.idleSessionTimeoutMs)}`);
      return s;
    } catch (error) {
      lose(s, `connect failed: ${describe(error)}`);
      if (!stopping.signal.aborted) log(`retrying connection in ${timing.reconnectDelayMs} ms`);
      await sleep(timing.reconnectDelayMs, stopping.signal);
      return null;
    }
  }

  /** True once the lock is held; false if the session was lost or stop was requested. */
  async function waitForLock(s: Session): Promise<boolean> {
    setState("waiting");
    while (!s.lost.signal.aborted && !stopping.signal.aborted) {
      try {
        const result = await s.client.query<{ locked: boolean }>("SELECT pg_try_advisory_lock($1::bigint) AS locked", [lockKey]);
        if (result.rows[0]?.locked === true) {
          s.holdsLock = true;
          return true;
        }
      } catch (error) {
        lose(s, `lock attempt failed: ${describe(error)}`);
        return false;
      }
      await sleep(timing.acquireRetryMs, s.lost.signal, stopping.signal);
    }
    return false;
  }

  async function heartbeat(s: Session): Promise<void> {
    while (!s.lost.signal.aborted && !stopping.signal.aborted) {
      await sleep(timing.heartbeatIntervalMs, s.lost.signal, stopping.signal);
      if (s.lost.signal.aborted || stopping.signal.aborted) return;
      try {
        await withTimeout(s.client.query("SELECT 1"), timing.heartbeatTimeoutMs, "heartbeat");
      } catch (error) {
        lose(s, `heartbeat failed: ${error instanceof Error && error.message.startsWith("heartbeat timed out") ? error.message : describe(error)}`);
        return;
      }
    }
  }

  /** Runs onLeader until `signal` aborts, restarting it after it returns or throws. */
  async function runLeaderWork(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      log("onLeader started");
      try {
        await Promise.resolve().then(() => options.onLeader(signal));
        if (!signal.aborted) log(`onLeader returned while still leader; restarting in ${timing.leaderRestartDelayMs} ms`);
      } catch (error) {
        if (!signal.aborted) log(`onLeader failed (${describe(error)}); restarting in ${timing.leaderRestartDelayMs} ms`);
      }
      if (signal.aborted) break;
      await sleep(timing.leaderRestartDelayMs, signal);
    }
    log("onLeader finished");
  }

  async function lead(s: Session): Promise<void> {
    setState("leader");
    const abort = new AbortController();
    leaderAbort = abort;
    const end = () => abort.abort();
    s.lost.signal.addEventListener("abort", end, { once: true });
    stopping.signal.addEventListener("abort", end, { once: true });
    if (s.lost.signal.aborted || stopping.signal.aborted) abort.abort();

    const beating = heartbeat(s);
    // Chain onto the previous run, so a new onLeader never overlaps the old one.
    const previous = work;
    work = (async () => {
      if (!(await settlesWithin(previous, 0))) log("waiting for the previous onLeader to finish");
      await previous;
      if (!abort.signal.aborted) await runLeaderWork(abort.signal);
    })();

    await untilAborted(abort.signal);
    s.lost.signal.removeEventListener("abort", end);
    stopping.signal.removeEventListener("abort", end);
    await beating;
  }

  async function run(): Promise<void> {
    log("starting");
    while (!stopping.signal.aborted) {
      const s = await connect();
      if (s === null || stopping.signal.aborted) continue;
      const acquired = await waitForLock(s);
      if (acquired && !stopping.signal.aborted) await lead(s);
      // Loss (or a lost lock attempt): discard this client and start again.
      // On stop, stop() owns the session (unlock, then close).
      if (!stopping.signal.aborted) lose(s, "leadership ended");
    }
  }

  const loop = run().catch((error: unknown) => log(`leadership loop crashed: ${describe(error)}`));

  async function shutdown(): Promise<void> {
    setState("stopping");
    stopping.abort();
    leaderAbort?.abort();

    if (!(await settlesWithin(work, timing.stopTimeoutMs))) {
      log(`onLeader did not finish within ${timing.stopTimeoutMs} ms; continuing shutdown`);
    }

    const s = session;
    if (s !== null && !s.lost.signal.aborted) {
      if (s.holdsLock) {
        try {
          await withTimeout(s.client.query("SELECT pg_advisory_unlock($1::bigint)", [lockKey]), 2_000, "unlock");
          log("lock released");
        } catch (error) {
          log(`unlock failed (${describe(error)}); closing the connection releases it`);
        }
      }
      s.lost.abort();
      s.holdsLock = false;
      await withTimeout(s.client.end(), 2_000, "disconnect").catch(() => {});
    }

    await settlesWithin(loop, 2_000);
    setState("stopped");
  }

  return {
    get state() {
      return state;
    },
    stop() {
      stopPromise ??= shutdown();
      return stopPromise;
    },
  };
}
