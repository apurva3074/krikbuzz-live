/**
 * Matches router, mounted at /api/matches (contract: docs/api.md).
 *
 *   GET  /api/matches                    public: every match with its score
 *   GET  /api/matches/:id/balls?since=S  public: every ball with seq > S (S = 0 when absent)
 *   POST /api/matches/:id/simulate       ADMIN: the leader bowls the next ball now
 *
 * The ball history has no result limit and is never truncated: it is read
 * from PostgreSQL in pages of MAX_DELIVERY_PAGE_SIZE with loadDeliveriesAfter()
 * and streamed to the client page by page (with backpressure), so memory per
 * request is bounded by one page whatever the history length. At most
 * `maxConcurrentHistoryReads` history reads run at once per instance; more
 * get 503 with Retry-After, so concurrent requests cannot exhaust the pool.
 *
 * A failure after the response started (a later page cannot be read, or the
 * stored history has a gap) aborts the connection instead of ending the JSON
 * array: the client gets an incomplete body, never a silently shortened one.
 *
 * Ball events carry player names (strikerName, nonStrikerName, bowlerName,
 * playerOutName) from `players`: one batched, cached lookup per page, never
 * one query per ball. In this history (not on the WebSocket's `ball` events)
 * each ball also carries `commentary`: its AI commentary line, or null when
 * it has none (yet). Lines are read with one query per page; like names they
 * are display-only, so a failed read leaves them null instead of failing.
 */
import type { Request, RequestHandler, Response } from "express";
import { Router } from "express";
import { AppError } from "../../errors/AppError.js";
import { UserRole } from "../../generated/prisma/client.js";
import { isPoolExhaustedError } from "../../lib/prismaErrors.js";
import { authenticate } from "../../middleware/authenticate.js";
import { requireRole } from "../../middleware/requireRole.js";
import { toBallEvent } from "../realtime/realtime.messages.js";
import type { Delivery } from "../scoring/scoring.types.js";
import { SimulatorRepositoryError } from "../simulator/simulator.errors.js";
import { INT4_MAX } from "../simulator/simulator.innings.js";
import { SimulatorCommandError, type SimulatorCommands } from "../simulator/simulator.orchestrator.js";
import { MAX_DELIVERY_PAGE_SIZE, type SimulatorRepository } from "../simulator/simulator.repository.js";
import { NO_PLAYER_DIRECTORY, type PlayerDirectory } from "../teams/players.directory.js";
import { NO_COMMENTARY, type CommentaryStore } from "../commentary/commentary.repository.js";
import type { MatchCatalog } from "./matches.catalog.js";

/** Same bound as the WebSocket's matchId (realtime.gateway.ts MAX_MATCH_ID_LENGTH). */
export const MAX_MATCH_ID_LENGTH = 64;
/** Retry-After (seconds) on a 503. */
export const RETRY_AFTER_SECONDS = 5;
export const DEFAULT_MAX_CONCURRENT_HISTORY_READS = 4;

export interface MatchesRouterDeps {
  catalog: MatchCatalog;
  /** The ball history reader (the main pool's repository). */
  store: Pick<SimulatorRepository, "loadDeliveriesAfter">;
  /** The simulator's manual-delivery command, or null when this process runs no simulator. */
  commands: SimulatorCommands | null;
  /** Ball history reads streaming at once per instance (default 4). */
  maxConcurrentHistoryReads?: number;
  /** Player names for ball events (default: none, every name null). */
  players?: PlayerDirectory;
  /** Commentary lines for the ball history (default: none, every `commentary` null). */
  commentary?: Pick<CommentaryStore, "loadCommentaryRange">;
}

const unavailable = (code: "SERVICE_UNAVAILABLE" | "SIMULATOR_UNAVAILABLE", message: string) =>
  new AppError(503, code, message, undefined, { headers: { "Retry-After": String(RETRY_AFTER_SECONDS) } });

const notFound = () => new AppError(404, "NOT_FOUND", "Match not found");

/** Database failures as client errors: pool exhaustion sheds with 503, anything else stays a 500. */
function databaseError(error: unknown): unknown {
  if (isPoolExhaustedError(error)) return unavailable("SERVICE_UNAVAILABLE", "The server is busy; retry later");
  if (error instanceof SimulatorRepositoryError && error.code === "POOL_EXHAUSTED") {
    return unavailable("SERVICE_UNAVAILABLE", "The server is busy; retry later");
  }
  return error;
}

export function parseMatchId(raw: unknown): string {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > MAX_MATCH_ID_LENGTH) {
    throw new AppError(400, "VALIDATION_ERROR", `Match id must be 1 to ${MAX_MATCH_ID_LENGTH} characters`);
  }
  return raw;
}

/** `since` from the query: absent = 0; otherwise one decimal integer from 0 to INT4_MAX. */
export function parseSince(raw: unknown): number {
  if (raw === undefined) return 0;
  if (typeof raw !== "string" || !/^(0|[1-9][0-9]*)$/.test(raw)) {
    throw new AppError(400, "VALIDATION_ERROR", `since must be given once, as an integer from 0 to ${INT4_MAX}`);
  }
  const since = Number(raw);
  if (!Number.isSafeInteger(since) || since > INT4_MAX) {
    throw new AppError(400, "VALIDATION_ERROR", `since must be given once, as an integer from 0 to ${INT4_MAX}`);
  }
  return since;
}

const DISCONNECTED = "client disconnected";

/** Resolves once `res` can take more data; rejects if the client is (or goes) away. */
function drained(res: Response): Promise<void> {
  if (res.destroyed) return Promise.reject(new Error(DISCONNECTED));
  return new Promise((resolve, reject) => {
    const onDrain = () => {
      res.off("close", onClose);
      resolve();
    };
    const onClose = () => {
      res.off("drain", onDrain);
      reject(new Error(DISCONNECTED));
    };
    res.once("drain", onDrain);
    res.once("close", onClose);
  });
}

/** Writes `chunk`, waiting for the socket to drain; rejects once the client is gone. */
async function send(res: Response, chunk: string): Promise<void> {
  if (res.destroyed) throw new Error(DISCONNECTED);
  if (!res.write(chunk)) await drained(res);
}

/** A page as JSON array elements, each validated by toBallEvent (throws on a malformed ball), with its commentary. */
function serializePage(page: HistoryPage, leadingComma: boolean, players: PlayerDirectory): string {
  return page.deliveries
    .map((delivery, i) => (leadingComma || i > 0 ? "," : "") + JSON.stringify({ ...toBallEvent(delivery, players), commentary: page.commentary.get(delivery.seq) ?? null }))
    .join("");
}

interface HistoryPage {
  deliveries: Delivery[];
  commentary: Map<number, string>;
}

class HistoryGapError extends Error {
  constructor(expected: number, actual: number) {
    super(`stored ball history has a gap: expected seq ${expected}, found ${actual}`);
    this.name = "HistoryGapError";
  }
}

export function createMatchesRouter(deps: MatchesRouterDeps): Router {
  const router = Router();
  const maxHistoryReads = deps.maxConcurrentHistoryReads ?? DEFAULT_MAX_CONCURRENT_HISTORY_READS;
  const players = deps.players ?? NO_PLAYER_DIRECTORY;
  const commentary = deps.commentary ?? NO_COMMENTARY;
  if (!Number.isInteger(maxHistoryReads) || maxHistoryReads < 1) {
    throw new RangeError("maxConcurrentHistoryReads must be a positive integer");
  }
  let historyReads = 0;

  router.get("/", async (_req, res) => {
    let matches;
    try {
      matches = await deps.catalog.listMatches();
    } catch (error) {
      throw databaseError(error);
    }
    res.status(200).json({ matches });
  });

  /** Reads one page after `after`, checking it continues the history without a gap. */
  async function readPage(matchId: string, after: number): Promise<HistoryPage> {
    let page: Delivery[];
    try {
      page = await deps.store.loadDeliveriesAfter(matchId, after, MAX_DELIVERY_PAGE_SIZE);
    } catch (error) {
      throw databaseError(error);
    }
    let expected = after + 1;
    for (const delivery of page) {
      // Seqs are gap-free from 1: the page must continue exactly at after + 1.
      if (delivery.seq !== expected) throw new HistoryGapError(expected, delivery.seq);
      expected += 1;
    }
    await players.ensure(page); // never throws: unknown names stay null
    let lines = new Map<number, string>();
    if (page.length > 0) {
      try {
        lines = await commentary.loadCommentaryRange(matchId, page[0]!.seq, page.at(-1)!.seq);
      } catch (error) {
        console.error(`[matches] commentary of ${matchId} could not be read (${error instanceof Error ? error.name : "unknown error"}); sent as null`);
      }
    }
    return { deliveries: page, commentary: lines };
  }

  const balls: RequestHandler = async (req: Request, res: Response) => {
    const matchId = parseMatchId(req.params.id);
    const since = parseSince(req.query.since);
    if (historyReads >= maxHistoryReads) throw unavailable("SERVICE_UNAVAILABLE", "Too many history reads in progress; retry later");
    historyReads += 1;
    try {
      let exists: boolean;
      try {
        exists = await deps.catalog.matchExists(matchId);
      } catch (error) {
        throw databaseError(error);
      }
      if (!exists) throw notFound();

      // The first page is read and serialized before anything is sent, so
      // its failure is an ordinary error response.
      let page = await readPage(matchId, since);
      let chunk = serializePage(page, false, players);
      let sentAny = page.deliveries.length > 0;
      res.status(200).type("application/json");
      try {
        await send(res, `{"balls":[${chunk}`);
        while (page.deliveries.length === MAX_DELIVERY_PAGE_SIZE) {
          page = await readPage(matchId, page.deliveries.at(-1)!.seq);
          chunk = serializePage(page, sentAny, players);
          sentAny ||= page.deliveries.length > 0;
          if (chunk.length > 0) await send(res, chunk);
        }
        if (res.destroyed) throw new Error(DISCONNECTED);
        res.end("]}");
      } catch (error) {
        // Headers and part of the body are out: abort, so the client sees an incomplete response, never a short one.
        if (!(error instanceof Error && error.message === DISCONNECTED)) {
          console.error(`[matches] ball history of ${matchId} aborted mid-stream: ${error instanceof Error ? error.name : "unknown error"}`);
        }
        res.destroy();
      }
    } finally {
      historyReads -= 1;
    }
  };
  router.get("/:id/balls", balls);

  router.post("/:id/simulate", authenticate, requireRole(UserRole.ADMIN), async (req, res) => {
    const matchId = parseMatchId(req.params.id);
    let exists: boolean;
    try {
      exists = await deps.catalog.matchExists(matchId);
    } catch (error) {
      throw databaseError(error);
    }
    if (!exists) throw notFound();
    const commands = deps.commands;
    if (commands === null) throw unavailable("SIMULATOR_UNAVAILABLE", "This instance does not run the simulator");
    if (matchId !== commands.matchId) {
      throw new AppError(409, "MATCH_NOT_SIMULATED", "This match is not driven by the simulator");
    }

    let delivery: Delivery;
    try {
      delivery = await commands.requestDelivery({ matchId });
    } catch (error) {
      if (!(error instanceof SimulatorCommandError)) throw error;
      if (error.code === "NOT_SIMULATED") throw new AppError(409, "MATCH_NOT_SIMULATED", "This match is not driven by the simulator");
      const messages = {
        NOT_LEADER: "This instance is not the simulator leader",
        BUSY: "Too many simulation requests are waiting",
        TIMEOUT: "The simulator did not start the delivery in time",
        DELIVERY_FAILED: "The delivery could not be persisted; nothing was written",
      } as const;
      throw unavailable("SIMULATOR_UNAVAILABLE", messages[error.code]);
    }
    await players.ensure([delivery]);
    res.status(200).json({ ball: toBallEvent(delivery, players) });
  });

  return router;
}
