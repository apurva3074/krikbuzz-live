/**
 * Match chat, mounted at /api/matches (docs/api.md "Match chat").
 *
 *   GET  /api/matches/:id/chat   public: history (latest, ?before=, ?after=)
 *   POST /api/matches/:id/chat   authenticated: send a message
 *
 * The sender is always the authenticated user (req.user, loaded from the
 * database by `authenticate`); nothing in the body can choose it.
 *
 * Every message is moderated BEFORE it is saved (chat.moderation.ts): a
 * rejected one answers 422 MESSAGE_REJECTED with the reason and is never
 * stored or broadcast; if moderation is unavailable the send answers 503
 * MODERATION_UNAVAILABLE and nothing is saved. Order: rate limit (so
 * moderation cannot be spammed), moderation, then the per-match queue.
 */
import { Router } from "express";
import { AppError } from "../../errors/AppError.js";
import { isPoolExhaustedError } from "../../lib/prismaErrors.js";
import { authenticate, requireAuthUser } from "../../middleware/authenticate.js";
import { validateBody } from "../../middleware/validate.js";
import { parseMatchId, RETRY_AFTER_SECONDS } from "../matches/matches.routes.js";
import { ChatQueueFullError, ChatSendQueue } from "./chat.queue.js";
import { ALLOW_ALL_MODERATOR, type ChatModerator, ModerationUnavailableError } from "./chat.moderation.js";
import { ChatRateLimiter } from "./chat.rate-limit.js";
import type { ChatRepository } from "./chat.repository.js";
import { parseChatHistoryQuery, type SendChatInput, sendChatSchema } from "./chat.schemas.js";

export interface ChatRouterDeps {
  chat: ChatRepository;
  /** Per-user send limits; defaults to 5 per 10 s and 30 per minute. */
  rateLimiter?: ChatRateLimiter;
  /** Per-match send queue; defaults to 50 pending per match and 2000 in all. */
  queue?: ChatSendQueue;
  /** Checks each message before it is saved; defaults to allowing everything. */
  moderator?: ChatModerator;
}

function databaseError(error: unknown): unknown {
  if (isPoolExhaustedError(error)) {
    return new AppError(503, "SERVICE_UNAVAILABLE", "The server is busy; retry later", undefined, {
      headers: { "Retry-After": String(RETRY_AFTER_SECONDS) },
    });
  }
  return error;
}

export function createChatRouter(deps: ChatRouterDeps): Router {
  const router = Router();
  const limiter = deps.rateLimiter ?? new ChatRateLimiter();
  const queue = deps.queue ?? new ChatSendQueue();
  const moderator = deps.moderator ?? ALLOW_ALL_MODERATOR;

  router.get("/:id/chat", async (req, res) => {
    const matchId = parseMatchId(req.params.id);
    const query = parseChatHistoryQuery(req.query as Record<string, unknown>);
    let page;
    try {
      page = await deps.chat.loadHistory(matchId, query);
    } catch (error) {
      throw databaseError(error);
    }
    if (page === null) throw new AppError(404, "NOT_FOUND", "Match not found");
    res.status(200).json(page);
  });

  router.post("/:id/chat", authenticate, validateBody(sendChatSchema), async (req, res) => {
    const matchId = parseMatchId(req.params.id);
    const { id, name } = requireAuthUser(req);
    const { text } = req.body as SendChatInput;
    const release = limiter.begin(id); // 429 before moderation, queueing or any database work
    let verdict: Awaited<ReturnType<ChatModerator["check"]>> = { allowed: true };
    try {
      // No moderation configured: no extra step (and no extra turn) before the queue.
      if (moderator !== ALLOW_ALL_MODERATOR) verdict = await moderator.check(text);
    } catch (error) {
      release(); // the user did nothing wrong
      if (error instanceof ModerationUnavailableError) {
        throw new AppError(503, "MODERATION_UNAVAILABLE", "Messages cannot be checked right now; try again shortly", undefined, {
          headers: { "Retry-After": String(RETRY_AFTER_SECONDS) },
        });
      }
      throw error;
    }
    // A rejected message still counts against the sender's rate limit.
    if (!verdict.allowed) throw new AppError(422, "MESSAGE_REJECTED", verdict.reason, { category: verdict.category });
    let result;
    try {
      // Waits without a database connection; one send at a time per match.
      result = await queue.run(matchId, () => deps.chat.sendMessage({ matchId, user: { id, name }, text }));
    } catch (error) {
      release(); // neither a full queue nor a server error counts against the user
      if (error instanceof ChatQueueFullError) {
        throw new AppError(503, "SERVICE_UNAVAILABLE", "Chat is busy; retry shortly", undefined, {
          headers: { "Retry-After": String(RETRY_AFTER_SECONDS) },
        });
      }
      throw databaseError(error);
    }
    switch (result.kind) {
      case "created":
        res.status(201).json({ message: result.message });
        return;
      case "match_not_found":
        throw new AppError(404, "NOT_FOUND", "Match not found");
      case "not_live":
        throw new AppError(409, "MATCH_NOT_LIVE", "Chat is open only while the match is live");
      case "duplicate":
        throw new AppError(409, "DUPLICATE_MESSAGE", "You just sent the same message");
    }
  });

  return router;
}
