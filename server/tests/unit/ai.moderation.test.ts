/**
 * AI chat moderation (fake AI client only): every message is checked before
 * it is saved; abusive ones answer 422 MESSAGE_REJECTED with the reason and
 * are never stored.
 */
import { randomUUID } from "node:crypto";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";

const findUnique = vi.hoisted(() => vi.fn());
vi.mock("../../src/lib/prisma.js", () => ({ prisma: { user: { findUnique } } }));

import { createApp } from "../../src/app.js";
import { signAccessToken } from "../../src/lib/jwt.js";
import type { AiClient } from "../../src/modules/ai/ai.client.js";
import { createFakeAiClient, failingHandler, hangingHandler, type FakeAiClient } from "../../src/modules/ai/ai.fake.js";
import { createChatModerator, DEFAULT_REJECTION_REASON } from "../../src/modules/chat/chat.moderation.js";
import { ChatRateLimiter } from "../../src/modules/chat/chat.rate-limit.js";
import type { ChatRepository } from "../../src/modules/chat/chat.repository.js";

const MATCH_ID = "demo";

function tokenFor(name = "Asha"): string {
  const id = randomUUID();
  findUnique.mockImplementation(async (args: { where: { id: string } }) =>
    args.where.id === id ? { id, name, email: "a@example.com", role: "FAN" } : null,
  );
  return `Bearer ${signAccessToken(id)}`;
}

function fakeRepository() {
  const sendMessage = vi.fn<ChatRepository["sendMessage"]>(async ({ matchId, user, text }) => ({
    kind: "created",
    message: { id: randomUUID(), matchId, seq: 1, text, createdAt: "2026-12-28T09:00:00.000Z", user },
  }));
  return { sendMessage, loadHistory: vi.fn<ChatRepository["loadHistory"]>() } satisfies ChatRepository;
}

/** Rejects messages containing "idiot", allows everything else. */
function moderatingAi(): FakeAiClient {
  return createFakeAiClient({
    moderation: (req) =>
      /idiot/i.test(req.prompt)
        ? { allowed: false, category: "harassment", reason: "Please don't insult other fans." }
        : { allowed: true, category: "none", reason: null },
  });
}

function appWith(options: { ai: AiClient | null; repository: ChatRepository; deadlineMs?: number }) {
  return createApp({
    ai: options.ai,
    chat: {
      repository: options.repository,
      rateLimiter: new ChatRateLimiter([{ max: 100, windowMs: 10_000 }]),
      moderator: createChatModerator(options.ai, { deadlineMs: options.deadlineMs ?? 200 }),
    },
  });
}

const send = (app: ReturnType<typeof createApp>, token: string, text: string) =>
  request(app).post(`/api/matches/${MATCH_ID}/chat`).set("Authorization", token).send({ text });

beforeEach(() => {
  findUnique.mockReset();
});

describe("POST /api/matches/:id/chat moderation", () => {
  it("rejects an abusive message with 422 and the reason, and never saves it", async () => {
    const repository = fakeRepository();
    const ai = moderatingAi();
    const res = await send(appWith({ ai, repository }), tokenFor(), "You are an idiot, ref");

    expect(res.status).toBe(422);
    expect(res.body).toEqual({
      error: { code: "MESSAGE_REJECTED", message: "Please don't insult other fans.", details: { category: "harassment" } },
    });
    expect(repository.sendMessage).not.toHaveBeenCalled();
    expect(ai.callsFor("moderation")).toHaveLength(1);
  });

  it("saves a clean message after checking it", async () => {
    const repository = fakeRepository();
    const ai = moderatingAi();
    const res = await send(appWith({ ai, repository }), tokenFor(), "  What a catch!  ");

    expect(res.status).toBe(201);
    expect(res.body.message.text).toBe("What a catch!");
    expect(repository.sendMessage).toHaveBeenCalledTimes(1);
    // The normalized text is checked, wrapped as data.
    expect(ai.callsFor("moderation")[0]!.prompt).toBe("<message>\nWhat a catch!\n</message>");
  });

  it("checks before saving: moderation runs first, the repository only after an allow", async () => {
    const order: string[] = [];
    const repository = fakeRepository();
    repository.sendMessage.mockImplementation(async ({ matchId, user, text }) => {
      order.push("saved");
      return { kind: "created", message: { id: "m1", matchId, seq: 1, text, createdAt: "2026-12-28T09:00:00.000Z", user } };
    });
    const ai = createFakeAiClient({
      moderation: () => {
        order.push("moderated");
        return { allowed: true, category: "none", reason: null };
      },
    });
    await send(appWith({ ai, repository }), tokenFor(), "Great over");
    expect(order).toEqual(["moderated", "saved"]);
  });

  it("uses a fixed reason when the model gives none", async () => {
    const ai = createFakeAiClient({ moderation: () => ({ allowed: false, category: "spam", reason: "   " }) });
    const res = await send(appWith({ ai, repository: fakeRepository() }), tokenFor(), "buy cheap tickets at example dot com");
    expect(res.status).toBe(422);
    expect(res.body.error.message).toBe(DEFAULT_REJECTION_REASON);
  });

  it("fails closed with 503 when moderation is unavailable or times out; nothing is saved", async () => {
    for (const handler of [failingHandler("UNAVAILABLE"), hangingHandler]) {
      const repository = fakeRepository();
      const res = await send(appWith({ ai: createFakeAiClient({ moderation: handler }), repository, deadlineMs: 50 }), tokenFor(), "Nice shot");
      expect(res.status).toBe(503);
      expect(res.body.error.code).toBe("MODERATION_UNAVAILABLE");
      expect(res.headers["retry-after"]).toBe("5");
      expect(repository.sendMessage).not.toHaveBeenCalled();
    }
  });

  it("rejects invalid model output (not a verdict) as unavailable, never as allowed", async () => {
    const repository = fakeRepository();
    const ai = createFakeAiClient({ moderation: () => ({ ok: true }) });
    const res = await send(appWith({ ai, repository }), tokenFor(), "hello");
    expect(res.status).toBe(503);
    expect(repository.sendMessage).not.toHaveBeenCalled();
  });

  it("validation and authentication still come first: no AI call for them", async () => {
    const ai = moderatingAi();
    const app = appWith({ ai, repository: fakeRepository() });
    expect((await request(app).post(`/api/matches/${MATCH_ID}/chat`).send({ text: "hi" })).status).toBe(401);
    expect((await send(app, tokenFor(), "   ")).status).toBe(400);
    expect(ai.calls).toHaveLength(0);
  });

  it("with AI off, messages are saved unmoderated", async () => {
    const repository = fakeRepository();
    const res = await send(appWith({ ai: null, repository }), tokenFor(), "You are an idiot, ref");
    expect(res.status).toBe(201);
  });
});
