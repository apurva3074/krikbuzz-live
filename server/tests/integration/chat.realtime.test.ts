import request from "supertest";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../../src/app.js";
import { ChatRateLimiter } from "../../src/modules/chat/chat.rate-limit.js";
import { type ChatDatabase, createChatRepository } from "../../src/modules/chat/chat.repository.js";
import { createFeedManager, type SubscriberSink } from "../../src/modules/realtime/realtime.feed.js";
import { startBallNotificationListener } from "../../src/modules/realtime/realtime.listener.js";
import { createSimulatorRepository } from "../../src/modules/simulator/simulator.repository.js";
import { prisma, resetDatabase } from "../support/db.js";
import { directTestUrl } from "../support/direct-test-url.js";
import { createUser, matchFixture, type TestUser } from "../support/prediction-fixtures.js";

/**
 * Chat delivery through the real LISTEN/NOTIFY path, the real feed manager
 * and real ball persistence, against the dedicated TEST database (guarded).
 */
vi.setConfig({ testTimeout: 120_000 });

const relaxedLimits = () => new ChatRateLimiter([{ max: 10_000, windowMs: 1_000 }]);
let asha: TestUser;

beforeEach(async () => {
  await resetDatabase();
  asha = await createUser("Asha");
});

afterAll(async () => {
  await resetDatabase();
  await prisma.$disconnect();
});

const waitFor = async (predicate: () => boolean, what: string, ms = 20_000) => {
  const deadline = Date.now() + ms;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
};

/** A real listener + feed manager + one subscriber of `matchId`. */
async function liveSubscriber(matchId: string) {
  const feeds = createFeedManager({ store: createSimulatorRepository(prisma), log: () => {} });
  const listener = startBallNotificationListener({
    connectionString: directTestUrl(),
    name: "chat-test",
    log: () => {},
    onNotification: (n) => feeds.onNotification(n),
    onChatNotification: (m) => feeds.onChatNotification(m),
  });
  expect(await listener.ready).toBe(true);
  const messages: { type: string; seq?: number; message?: { seq: number; text: string }; [key: string]: unknown }[] = [];
  const sink: SubscriberSink = { send: (data) => void messages.push(JSON.parse(data)), close: () => {} };
  const subscription = feeds.subscribe({ matchId, since: null, sink });
  await waitFor(() => subscription.state === "live", "the subscriber to go live");
  return {
    messages,
    subscription,
    chats: () => messages.filter((m) => m.type === "chat").map((m) => m.message!),
    stop: async () => {
      await listener.stop();
      await feeds.stop();
    },
  };
}

describe("chat over the live WebSocket feed", () => {
  it("delivers a committed message to live subscribers, persisted before it is broadcast", async () => {
    const f = matchFixture({ matchId: "chat-live", seed: 7 });
    await f.seed(3);
    const app = createApp({ chat: { rateLimiter: relaxedLimits() } });
    const sub = await liveSubscriber(f.matchId);
    let storedWhenReceived: number | null = null;
    try {
      const res = await request(app).post(`/api/matches/${f.matchId}/chat`).set("Authorization", asha.auth).send({ text: "Hello" });
      expect(res.status).toBe(201);
      await waitFor(() => sub.chats().length === 1, "the chat event");
      storedWhenReceived = await prisma.chatMessage.count({ where: { matchId: f.matchId, seq: 1 } });
      expect(sub.messages.find((m) => m.type === "chat")).toEqual({ type: "chat", matchId: f.matchId, message: res.body.message });
      expect(storedWhenReceived).toBe(1);
      expect(sub.subscription.lastSentSeq).toBe(3); // the ball cursor did not move
    } finally {
      await sub.stop();
    }
  });

  it("never broadcasts a message whose transaction rolled back", async () => {
    const f = matchFixture({ matchId: "chat-rollback", seed: 7 });
    await f.seed(0);
    // Runs krikbuzz_chat_send (insert + notify) inside a transaction that is then rolled back.
    let ran = false;
    const failing: ChatDatabase = {
      $queryRaw: (query, ...values) =>
        prisma.$transaction(async (tx) => {
          await tx.$queryRaw(query, ...values);
          ran = true;
          throw new Error("injected failure after the function ran");
        }) as never,
    };
    const app = createApp({ chat: { repository: createChatRepository(failing), rateLimiter: relaxedLimits() } });
    const sub = await liveSubscriber(f.matchId);
    try {
      const res = await request(app).post(`/api/matches/${f.matchId}/chat`).set("Authorization", asha.auth).send({ text: "Lost" });
      expect(res.status).toBe(500);
      expect(ran).toBe(true); // the function did insert and notify, inside the rolled-back transaction
      await request(createApp({ chat: { rateLimiter: relaxedLimits() } }))
        .post(`/api/matches/${f.matchId}/chat`)
        .set("Authorization", asha.auth)
        .send({ text: "Kept" });
      await waitFor(() => sub.chats().length === 1, "the second message");
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(sub.chats().map((m) => [m.seq, m.text])).toEqual([[1, "Kept"]]); // seq 1: the failed one left no trace
      expect(await prisma.chatMessage.count()).toBe(1);
    } finally {
      await sub.stop();
    }
  });

  it("missed messages are recovered from history after reconnecting (GET ?after=<last seq seen>)", async () => {
    const f = matchFixture({ matchId: "chat-recover", seed: 7 });
    await f.seed(0);
    const app = createApp({ chat: { rateLimiter: relaxedLimits() } });
    const first = await liveSubscriber(f.matchId);
    let lastSeen = 0;
    try {
      await request(app).post(`/api/matches/${f.matchId}/chat`).set("Authorization", asha.auth).send({ text: "one" });
      await waitFor(() => first.chats().length === 1, "message 1");
      lastSeen = first.chats().at(-1)!.seq;
    } finally {
      await first.stop(); // the client disconnects
    }
    for (const text of ["two", "three", "four"]) {
      await request(app).post(`/api/matches/${f.matchId}/chat`).set("Authorization", asha.auth).send({ text });
    }
    const second = await liveSubscriber(f.matchId); // reconnects: nothing is replayed over the socket
    try {
      const recovered = await request(app).get(`/api/matches/${f.matchId}/chat?after=${lastSeen}`);
      expect(recovered.body.messages.map((m: { seq: number; text: string }) => [m.seq, m.text])).toEqual([
        [2, "two"],
        [3, "three"],
        [4, "four"],
      ]);
      expect(recovered.body.hasMore).toBe(false);
      await request(app).post(`/api/matches/${f.matchId}/chat`).set("Authorization", asha.auth).send({ text: "five" });
      await waitFor(() => second.chats().length === 1, "message 5");
      expect(second.chats()[0]!.seq).toBe(5); // live delivery continues right after the recovered range
    } finally {
      await second.stop();
    }
  });

  it("a chat burst does not delay or reorder ball delivery", async () => {
    const f = matchFixture({ matchId: "chat-burst", seed: 7 });
    await f.seed(2);
    const app = createApp({ chat: { rateLimiter: relaxedLimits() } });
    const sub = await liveSubscriber(f.matchId);
    try {
      const users = [asha, await createUser("Ben"), await createUser("Cara")];
      const burst = Promise.all(
        Array.from({ length: 30 }, (_, i) =>
          request(app).post(`/api/matches/${f.matchId}/chat`).set("Authorization", users[i % 3]!.auth).send({ text: `burst ${i}` }),
        ),
      );
      await f.persistRange(3, 8); // six balls through the real ball transaction, during the burst
      const sent = await burst;
      expect(sent.every((r) => r.status === 201)).toBe(true);
      await waitFor(() => sub.messages.filter((m) => m.type === "ball").length === 6 && sub.chats().length === 30, "every ball and message");
      expect(sub.messages.filter((m) => m.type === "ball").map((m) => m.seq)).toEqual([3, 4, 5, 6, 7, 8]);
      expect(sub.chats().map((m) => m.seq).sort((a, b) => a - b)).toEqual(Array.from({ length: 30 }, (_, i) => i + 1));
      expect(sub.subscription.lastSentSeq).toBe(8);
    } finally {
      await sub.stop();
    }
  });
});
