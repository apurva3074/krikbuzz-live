import { describe, expect, it } from "vitest";
import { ChatQueueFullError, ChatSendQueue, DEFAULT_MAX_PENDING_PER_MATCH, DEFAULT_MAX_PENDING_TOTAL } from "../../src/modules/chat/chat.queue.js";

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("ChatSendQueue", () => {
  it("uses the approved limits by default: 50 per match, 2000 in all", () => {
    const queue = new ChatSendQueue();
    expect([queue.maxPendingPerMatch, queue.maxPendingTotal]).toEqual([50, 2_000]);
    expect([DEFAULT_MAX_PENDING_PER_MATCH, DEFAULT_MAX_PENDING_TOTAL]).toEqual([50, 2_000]);
  });

  it("runs sends of one match one at a time, in arrival order", async () => {
    const queue = new ChatSendQueue();
    const log: string[] = [];
    let running = 0;
    let maxRunning = 0;
    const gates = [deferred(), deferred(), deferred()];
    const results = gates.map((gate, i) =>
      queue.run("demo", async () => {
        running += 1;
        maxRunning = Math.max(maxRunning, running);
        log.push(`start ${i}`);
        await gate.promise;
        log.push(`end ${i}`);
        running -= 1;
        return i;
      }),
    );
    await flush();
    expect(log).toEqual(["start 0"]);
    gates[2]!.resolve();
    gates[1]!.resolve();
    await flush();
    expect(log).toEqual(["start 0"]); // later sends wait for the first, whatever their own state
    gates[0]!.resolve();
    expect(await Promise.all(results)).toEqual([0, 1, 2]);
    expect(log).toEqual(["start 0", "end 0", "start 1", "end 1", "start 2", "end 2"]);
    expect(maxRunning).toBe(1);
  });

  it("lets different matches proceed concurrently", async () => {
    const queue = new ChatSendQueue();
    const a = deferred();
    const started: string[] = [];
    const first = queue.run("match-a", async () => {
      started.push("a");
      await a.promise;
    });
    const second = queue.run("match-b", async () => {
      started.push("b");
    });
    await second;
    expect(started).toEqual(["a", "b"]); // b finished while a was still running
    a.resolve();
    await first;
  });

  it("a failed send does not block the sends behind it, and its error reaches its caller", async () => {
    const queue = new ChatSendQueue();
    const failing = queue.run("demo", async () => {
      throw new Error("database down");
    });
    const next = queue.run("demo", async () => "sent");
    await expect(failing).rejects.toThrow("database down");
    await expect(next).resolves.toBe("sent");
    expect(queue.pending()).toBe(0);
  });

  it("refuses at once when a match has 50 pending sends; other matches are unaffected", async () => {
    const queue = new ChatSendQueue();
    const gate = deferred();
    const accepted = Array.from({ length: 50 }, () => queue.run("demo", () => gate.promise));
    await expect(queue.run("demo", async () => "never runs")).rejects.toBeInstanceOf(ChatQueueFullError);
    await expect(queue.run("demo", async () => "never runs")).rejects.toMatchObject({ scope: "match" });
    await expect(queue.run("other", async () => "ok")).resolves.toBe("ok");
    expect(queue.pending("demo")).toBe(50);
    gate.resolve();
    await Promise.all(accepted);
    await expect(queue.run("demo", async () => "room again")).resolves.toBe("room again");
  });

  it("refuses when 2000 sends are pending across matches", async () => {
    const queue = new ChatSendQueue({ maxPendingPerMatch: 50, maxPendingTotal: 2_000 });
    const gate = deferred();
    const accepted: Promise<unknown>[] = [];
    for (let m = 0; m < 40; m += 1) for (let i = 0; i < 50; i += 1) accepted.push(queue.run(`m${m}`, () => gate.promise));
    expect(queue.pending()).toBe(2_000);
    await expect(queue.run("m-new", async () => "never")).rejects.toMatchObject({ scope: "total" });
    gate.resolve();
    await Promise.all(accepted);
    expect(queue.pending()).toBe(0);
  });

  it("removes a match's queue as soon as it is idle, so memory stays bounded", async () => {
    const queue = new ChatSendQueue();
    for (let m = 0; m < 500; m += 1) await queue.run(`match-${m}`, async () => undefined);
    await flush();
    expect(queue.size).toBe(0);
    expect(queue.pending()).toBe(0);
    const gate = deferred();
    const busy = queue.run("demo", () => gate.promise);
    expect(queue.size).toBe(1);
    gate.resolve();
    await busy;
    await flush();
    expect(queue.size).toBe(0);
  });

  it("a send queued behind a removed-and-recreated queue still runs in order", async () => {
    const queue = new ChatSendQueue();
    await queue.run("demo", async () => undefined);
    await flush();
    const order: number[] = [];
    await Promise.all([1, 2, 3].map((i) => queue.run("demo", async () => void order.push(i))));
    expect(order).toEqual([1, 2, 3]);
  });

  it("rejects invalid limits", () => {
    expect(() => new ChatSendQueue({ maxPendingPerMatch: 0 })).toThrow(RangeError);
    expect(() => new ChatSendQueue({ maxPendingTotal: 1.5 })).toThrow(RangeError);
  });
});
