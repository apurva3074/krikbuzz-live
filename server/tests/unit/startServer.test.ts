import type { Server } from "node:http";
import type { Express } from "express";
import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../../src/app.js";
import { initPasswordHashing, verifyPassword } from "../../src/lib/password.js";
import { startServer } from "../../src/startServer.js";

/**
 * Audit finding D1 at startup: initialisation must complete before the HTTP
 * server starts listening, and a failed initialisation must never listen.
 */
const silent = () => {};

function deferred() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** A fake Express app whose listen() succeeds (or fails) asynchronously. */
function fakeApp(listenError?: Error) {
  const server = { close: vi.fn() } as unknown as Server;
  const listen = vi.fn((_port: number, callback: (error?: Error) => void) => {
    setImmediate(() => callback(listenError));
    return server;
  });
  return { app: { listen } as unknown as Express, listen, server };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

let realServer: Server | undefined;
afterEach(async () => {
  if (realServer) await new Promise((resolve) => realServer!.close(resolve));
  realServer = undefined;
});

describe("startServer", () => {
  it("does not create the app or listen until initialisation has completed", async () => {
    const init = deferred();
    const { app, listen, server } = fakeApp();
    const createAppSpy = vi.fn(() => app);

    const started = startServer({ initPasswordHashing: () => init.promise, createApp: createAppSpy, port: 4999, log: silent });
    await flush();
    await flush();

    expect(createAppSpy).not.toHaveBeenCalled();
    expect(listen).not.toHaveBeenCalled();

    init.resolve();
    await expect(started).resolves.toBe(server);
    expect(listen).toHaveBeenCalledTimes(1);
    expect(listen.mock.calls[0]![0]).toBe(4999);
  });

  it("calls initialisation exactly once, before listen", async () => {
    const order: string[] = [];
    const { app, listen } = fakeApp();
    listen.mockImplementation((_port, callback) => {
      order.push("listen");
      setImmediate(() => callback());
      return {} as Server;
    });

    await startServer({
      initPasswordHashing: async () => {
        order.push("init");
      },
      createApp: () => app,
      port: 4999,
      log: silent,
    });

    expect(order).toEqual(["init", "listen"]);
  });

  it("rejects and never listens when initialisation fails", async () => {
    const { app, listen } = fakeApp();
    const createAppSpy = vi.fn(() => app);

    await expect(
      startServer({
        initPasswordHashing: () => Promise.reject(new Error("bcrypt unavailable")),
        createApp: createAppSpy,
        port: 4999,
        log: silent,
      }),
    ).rejects.toThrow("bcrypt unavailable");

    expect(createAppSpy).not.toHaveBeenCalled();
    expect(listen).not.toHaveBeenCalled();
  });

  it("rejects when the port cannot be bound", async () => {
    const bindError = Object.assign(new Error("listen EADDRINUSE"), { code: "EADDRINUSE" });
    const { app } = fakeApp(bindError);
    const log = vi.fn();

    await expect(
      startServer({ initPasswordHashing: async () => {}, createApp: () => app, port: 4999, log }),
    ).rejects.toBe(bindError);
    expect(log).not.toHaveBeenCalled();
  });

  it("end to end: real init + real app — the first request finds the dummy hash ready", async () => {
    realServer = await startServer({ initPasswordHashing, createApp, port: 0, log: silent });

    // The server is accepting requests only now; the dummy hash already exists,
    // so an unknown-user check works without any lazy initialisation.
    expect(await verifyPassword("anything", null)).toBe(false);
    const res = await request(realServer).get("/api/health");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "ok" });
  });
});
