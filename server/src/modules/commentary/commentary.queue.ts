/**
 * Background ball commentary: one AI line per persisted delivery.
 *
 * The simulator calls enqueue(delivery) AFTER the ball's transaction has
 * committed (and its notification was sent to every instance). enqueue is
 * synchronous, never throws and never waits: the job runs later, on this
 * queue, so the score update can never be delayed by the AI, and an AI
 * failure can never affect the simulation.
 *
 * Jobs run at most `concurrency` at a time. The queue is bounded: when
 * `maxPending` jobs are waiting, the OLDEST waiting one is dropped (a line
 * for a ball long gone matters least). Each job has an overall deadline; a
 * failed job is logged and dropped, never retried beyond the AI client's own
 * retries (commentary is optional; the ball is already live).
 *
 * A job: names for the delivery's players -> AI request -> clean line ->
 * commentary.saveCommentary (insert + pg_notify, which every instance's
 * listener turns into a `commentary` WebSocket event).
 */
import { AiError, type AiClient } from "../ai/ai.client.js";
import type { Delivery } from "../scoring/scoring.types.js";
import type { PlayerDirectory } from "../teams/players.directory.js";
import { buildCommentaryRequest, cleanCommentaryLine } from "./commentary.prompt.js";
import type { CommentaryStore } from "./commentary.repository.js";

export interface CommentaryQueueOptions {
  ai: AiClient;
  store: Pick<CommentaryStore, "saveCommentary">;
  players: PlayerDirectory;
  /** Jobs running at once (default 2). */
  concurrency?: number;
  /** Jobs waiting at most; beyond it the oldest waiting job is dropped (default 20). */
  maxPending?: number;
  /** Overall deadline of one AI call (default 30 s). */
  deadlineMs?: number;
  log?: (message: string) => void;
}

export interface CommentaryQueueStats {
  pending: number;
  running: number;
  saved: number;
  dropped: number;
  failed: number;
}

export interface CommentaryQueue {
  /** Schedules commentary for a persisted delivery. Synchronous; never throws. */
  enqueue(delivery: Delivery): void;
  stats(): CommentaryQueueStats;
  /** Resolves when nothing is waiting or running (tests). */
  idle(): Promise<void>;
  /** Drops waiting jobs and aborts running ones. Idempotent. */
  stop(): Promise<void>;
}

function describe(error: unknown): string {
  if (error instanceof AiError) return `${error.name} ${error.code}`;
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;
    return `${error.name}${typeof code === "string" ? ` (${code})` : ""}`;
  }
  return "unknown error";
}

export function createCommentaryQueue(options: CommentaryQueueOptions): CommentaryQueue {
  const concurrency = options.concurrency ?? 2;
  const maxPending = options.maxPending ?? 20;
  const deadlineMs = options.deadlineMs ?? 30_000;
  if (!Number.isSafeInteger(concurrency) || concurrency < 1) throw new RangeError("concurrency must be a positive integer");
  if (!Number.isSafeInteger(maxPending) || maxPending < 1) throw new RangeError("maxPending must be a positive integer");
  const log = (message: string) => (options.log ?? console.log)(`[commentary] ${message}`);

  const waiting: Delivery[] = [];
  const running = new Set<Promise<void>>();
  const stopping = new AbortController();
  let stopped = false;
  const counts = { saved: 0, dropped: 0, failed: 0 };
  let idleWaiters: (() => void)[] = [];

  function checkIdle(): void {
    if (waiting.length > 0 || running.size > 0) return;
    const waiters = idleWaiters;
    idleWaiters = [];
    for (const resolve of waiters) resolve();
  }

  async function runJob(delivery: Delivery): Promise<void> {
    const at = `${delivery.matchId}#${delivery.seq}`;
    try {
      await options.players.ensure([delivery]); // never throws
      const output = await options.ai.generate({ ...buildCommentaryRequest(delivery, options.players), deadlineMs, signal: stopping.signal });
      const text = cleanCommentaryLine(output.line);
      if (text === null) {
        counts.failed += 1;
        log(`ball ${at}: empty commentary; skipped`);
        return;
      }
      if (stopped) return;
      await options.store.saveCommentary({ matchId: delivery.matchId, ballSeq: delivery.seq, text });
      counts.saved += 1;
    } catch (error) {
      if (stopped) return;
      counts.failed += 1;
      log(`ball ${at}: no commentary (${describe(error)})`);
    }
  }

  function pump(): void {
    while (!stopped && running.size < concurrency && waiting.length > 0) {
      const delivery = waiting.shift()!;
      const job: Promise<void> = runJob(delivery).finally(() => {
        running.delete(job);
        pump();
        checkIdle();
      });
      running.add(job);
    }
  }

  return {
    enqueue(delivery) {
      try {
        if (stopped) return;
        if (waiting.length >= maxPending) {
          const oldest = waiting.shift()!;
          counts.dropped += 1;
          log(`queue full: dropped commentary for ${oldest.matchId}#${oldest.seq}`);
        }
        waiting.push(delivery);
        // Starts on a later turn: the caller (the simulator's tick) returns first.
        queueMicrotask(pump);
      } catch {
        // Never let commentary affect the caller.
      }
    },

    stats() {
      return { pending: waiting.length, running: running.size, ...counts };
    },

    idle() {
      if (waiting.length === 0 && running.size === 0) return Promise.resolve();
      return new Promise((resolve) => idleWaiters.push(resolve));
    },

    async stop() {
      if (stopped) return;
      stopped = true;
      waiting.length = 0;
      stopping.abort();
      await Promise.allSettled([...running]);
      checkIdle();
    },
  };
}
