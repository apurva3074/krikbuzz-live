/**
 * Pure logic of the WebSocket load test (loadtest/ws-load-test.ts): target
 * allowlisting, argument parsing, per-client sequence checking and the
 * cross-client delivery spread. No I/O here, so it is unit-tested
 * (tests/unit/loadtest.test.ts) without opening any connection.
 */

export interface LoadTestOptions {
  baseUrl: URL;
  matchId: string;
  clients: number;
  durationSeconds: number;
  /** Clients disconnected mid-run, then reconnected with `since`. */
  reconnectClients: number;
  /** Seconds after the start at which they disconnect. */
  disconnectAtSeconds: number;
  /** Seconds they stay disconnected. */
  offlineSeconds: number;
  /** Delay between successive initial connections. */
  rampMs: number;
  /** Origin header to send, or null to send none (a non-browser client). */
  origin: string | null;
}

export class LoadTestUsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LoadTestUsageError";
  }
}

const positiveInt = (name: string, raw: string | undefined, fallback: number, min = 1): number => {
  if (raw === undefined) return fallback;
  if (!/^[0-9]+$/.test(raw) || Number(raw) < min) throw new LoadTestUsageError(`--${name} must be an integer of at least ${min}`);
  return Number(raw);
};

/** Parses `--name value` / `--name=value` arguments. */
export function parseArgs(argv: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (!arg.startsWith("--")) throw new LoadTestUsageError(`Unexpected argument: ${arg}`);
    const eq = arg.indexOf("=");
    const name = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
    const value = eq === -1 ? argv[(i += 1)] : arg.slice(eq + 1);
    if (value === undefined) throw new LoadTestUsageError(`--${name} needs a value`);
    if (name in out) throw new LoadTestUsageError(`--${name} was given more than once`);
    out[name] = value;
  }
  return out;
}

/**
 * The allowlist: LOADTEST_ALLOWED_HOSTS, comma-separated hostnames (exact,
 * case-insensitive). Empty or unset allows nothing: the script never runs
 * against a host nobody listed.
 */
export function parseAllowlist(raw: string | undefined): Set<string> {
  return new Set(
    (raw ?? "")
      .split(",")
      .map((host) => host.trim().toLowerCase())
      .filter((host) => host.length > 0),
  );
}

export function resolveOptions(argv: readonly string[], allowedHostsRaw: string | undefined): LoadTestOptions {
  const args = parseArgs(argv);
  const known = new Set(["base-url", "match", "clients", "duration", "reconnect-clients", "disconnect-at", "offline", "ramp-ms", "origin"]);
  for (const name of Object.keys(args)) if (!known.has(name)) throw new LoadTestUsageError(`Unknown option --${name}`);

  const raw = args["base-url"];
  if (raw === undefined) throw new LoadTestUsageError("--base-url is required (e.g. --base-url https://krikbuzz-test.onrender.com)");
  let baseUrl: URL;
  try {
    baseUrl = new URL(raw);
  } catch {
    throw new LoadTestUsageError("--base-url is not a valid URL");
  }
  if (baseUrl.protocol !== "http:" && baseUrl.protocol !== "https:") throw new LoadTestUsageError("--base-url must be http:// or https://");
  if (baseUrl.username || baseUrl.password) throw new LoadTestUsageError("--base-url must not contain credentials");
  const allowed = parseAllowlist(allowedHostsRaw);
  if (allowed.size === 0) {
    throw new LoadTestUsageError("LOADTEST_ALLOWED_HOSTS is not set: list the test/live hostnames this script may target, comma-separated");
  }
  if (!allowed.has(baseUrl.hostname.toLowerCase())) {
    throw new LoadTestUsageError(`Refusing to run: ${baseUrl.hostname} is not in LOADTEST_ALLOWED_HOSTS`);
  }

  const clients = positiveInt("clients", args.clients, 50);
  const reconnectClients = positiveInt("reconnect-clients", args["reconnect-clients"], 10, 0);
  if (reconnectClients > clients) throw new LoadTestUsageError("--reconnect-clients cannot exceed --clients");
  const durationSeconds = positiveInt("duration", args.duration, 60);
  const disconnectAtSeconds = positiveInt("disconnect-at", args["disconnect-at"], 20);
  const offlineSeconds = positiveInt("offline", args.offline, 10);
  if (reconnectClients > 0 && disconnectAtSeconds + offlineSeconds >= durationSeconds) {
    throw new LoadTestUsageError("--disconnect-at + --offline must end before --duration, so reconnected clients are verified live");
  }
  const matchId = args.match ?? "demo";
  if (matchId.length === 0 || matchId.length > 64) throw new LoadTestUsageError("--match must be 1 to 64 characters");

  return {
    baseUrl,
    matchId,
    clients,
    durationSeconds,
    reconnectClients,
    disconnectAtSeconds,
    offlineSeconds,
    rampMs: positiveInt("ramp-ms", args["ramp-ms"], 20, 0),
    origin: args.origin ?? null,
  };
}

/** The WebSocket URL for a match: http(s) -> ws(s), path /ws, matchId and optional since. */
export function wsUrl(baseUrl: URL, matchId: string, since: number | null): string {
  const url = new URL("/ws", baseUrl);
  url.protocol = baseUrl.protocol === "https:" ? "wss:" : "ws:";
  url.searchParams.set("matchId", matchId);
  if (since !== null) url.searchParams.set("since", String(since));
  return url.toString();
}

export type Violation =
  | { kind: "duplicate"; seq: number; cursor: number }
  | { kind: "gap"; expected: number; got: number }
  | { kind: "protocol"; detail: string };

/**
 * Checks one client's message stream against the protocol: after `ready`
 * (cursor = lastSeq) or during a reconnect (cursor = since), every `ball`
 * must be exactly cursor + 1; `resumed` must report the cursor reached by
 * the replay. A duplicate (seq <= cursor) or a gap (seq > cursor + 1) is a
 * violation; the cursor then follows the received seq so later balls are
 * still checked.
 */
export class SequenceTracker {
  cursor: number | null;
  /** True once `ready` or `resumed` arrived: later balls are live deliveries. */
  live = false;
  readonly violations: Violation[] = [];
  readonly seqs: number[] = [];
  /** First cursor of this connection (snapshot lastSeq or since). */
  startCursor: number | null;
  /** The replay boundary a reconnect's `resumed` reported (null before it, and for fresh connections). */
  replayedThroughSeq: number | null = null;

  constructor(since: number | null) {
    this.cursor = since;
    this.startCursor = since;
  }

  /** Returns the seq of a ball delivered live (for spread measurement), else null. */
  onMessage(message: unknown): number | null {
    if (typeof message !== "object" || message === null) {
      this.violations.push({ kind: "protocol", detail: "non-object message" });
      return null;
    }
    const m = message as { type?: unknown; seq?: unknown; lastSeq?: unknown; replayedThroughSeq?: unknown; requestedSince?: unknown };
    if (m.type === "ready") {
      if (this.cursor !== null || typeof m.lastSeq !== "number") {
        this.violations.push({ kind: "protocol", detail: "unexpected ready" });
        return null;
      }
      this.cursor = m.lastSeq;
      this.startCursor = m.lastSeq;
      this.live = true;
      return null;
    }
    if (m.type === "resumed") {
      if (this.live || m.requestedSince !== this.startCursor || m.replayedThroughSeq !== this.cursor) {
        this.violations.push({ kind: "protocol", detail: `resumed(${String(m.requestedSince)}, ${String(m.replayedThroughSeq)}) at cursor ${this.cursor}` });
      }
      if (typeof m.replayedThroughSeq === "number") this.replayedThroughSeq = m.replayedThroughSeq;
      this.live = true;
      return null;
    }
    if (m.type === "ball") {
      if (typeof m.seq !== "number" || !Number.isInteger(m.seq)) {
        this.violations.push({ kind: "protocol", detail: "ball without an integer seq" });
        return null;
      }
      if (this.cursor === null) {
        this.violations.push({ kind: "protocol", detail: "ball before ready" });
        this.cursor = m.seq;
        return null;
      }
      if (m.seq <= this.cursor) {
        this.violations.push({ kind: "duplicate", seq: m.seq, cursor: this.cursor });
        return null;
      }
      if (m.seq !== this.cursor + 1) this.violations.push({ kind: "gap", expected: this.cursor + 1, got: m.seq });
      this.cursor = m.seq;
      this.seqs.push(m.seq);
      return this.live ? m.seq : null;
    }
    this.violations.push({ kind: "protocol", detail: `unknown message type ${String(m.type)}` });
    return null;
  }
}

/** First and last receive time of each live-delivered seq across clients. */
export class SpreadTracker {
  private readonly bySeq = new Map<number, { first: number; last: number; clients: number }>();

  record(seq: number, at: number): void {
    const entry = this.bySeq.get(seq);
    if (entry === undefined) this.bySeq.set(seq, { first: at, last: at, clients: 1 });
    else {
      entry.first = Math.min(entry.first, at);
      entry.last = Math.max(entry.last, at);
      entry.clients += 1;
    }
  }

  /** Spread (last - first, ms) per seq received live by at least `minClients` clients. */
  spreads(minClients: number): { seq: number; spreadMs: number; clients: number }[] {
    return [...this.bySeq.entries()]
      .filter(([, e]) => e.clients >= minClients)
      .map(([seq, e]) => ({ seq, spreadMs: e.last - e.first, clients: e.clients }))
      .sort((a, b) => a.seq - b.seq);
  }
}

export function percentile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index]!;
}
