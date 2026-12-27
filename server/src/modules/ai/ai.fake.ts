/**
 * A deterministic, in-process AiClient: no network, no key.
 *
 * Tests pass a handler per task; each receives the request and returns the
 * raw output (or a promise of it, or throws). The output is validated against
 * the request's schema exactly as the real client's is, and an invalid output
 * becomes AiError("INVALID_OUTPUT"). Every request is recorded in `calls`.
 * Deadlines and abort signals are honoured, so a handler that never settles
 * behaves like a hung provider.
 *
 * With no handler for a task, DEFAULT_FAKE_HANDLERS answers (AI_PROVIDER=fake
 * in development): template commentary, a small word-list moderator, and an
 * Ask the Match answer that only ever refuses (the fake cannot phrase facts).
 */
import { AiError, type AiClient, type AiRequest, type AiTask } from "./ai.client.js";

export type FakeAiHandler = (request: AiRequest<unknown>) => unknown;

export interface FakeAiClient extends AiClient {
  /** Every request, in order (including ones that failed). */
  readonly calls: AiRequest<unknown>[];
  callsFor(task: AiTask): AiRequest<unknown>[];
  /** Replaces the handler of a task. */
  setHandler(task: AiTask, handler: FakeAiHandler): void;
}

/** Words the default moderation handler rejects (development only; tests set their own handler). */
const FAKE_BLOCKED_WORDS = ["idiot", "stupid", "moron", "loser", "trash"];

export const DEFAULT_FAKE_HANDLERS: Readonly<Record<AiTask, FakeAiHandler>> = Object.freeze({
  commentary: (request) => {
    // The prompt's first line is "Delivery: <summary>" (commentary.prompt.ts).
    const summary = /^Delivery: (.*)$/m.exec(request.prompt)?.[1] ?? "Another delivery";
    return { line: `${summary}.` };
  },
  moderation: (request) => {
    const text = /<message>\n([\s\S]*)\n<\/message>/.exec(request.prompt)?.[1]?.toLowerCase() ?? "";
    const hit = FAKE_BLOCKED_WORDS.some((word) => new RegExp(`\\b${word}\\b`).test(text));
    return hit
      ? { allowed: false, category: "harassment", reason: "Personal insults are not allowed in the match chat." }
      : { allowed: true, category: "none", reason: null };
  },
  ask: () => ({ answerable: false, answer: "", usedFacts: [] }),
});

/** Resolves with the handler's output, or rejects at the deadline / on abort. */
function settle<T>(request: AiRequest<T>, run: () => unknown): Promise<unknown> {
  return new Promise((resolve, reject) => {
    if (request.signal?.aborted) return reject(new AiError("ABORTED", request.task));
    let timer: NodeJS.Timeout | undefined;
    const cleanup = () => {
      if (timer !== undefined) clearTimeout(timer);
      request.signal?.removeEventListener("abort", onAbort);
    };
    const onAbort = () => {
      cleanup();
      reject(new AiError("ABORTED", request.task));
    };
    request.signal?.addEventListener("abort", onAbort, { once: true });
    if (request.deadlineMs !== undefined) {
      timer = setTimeout(() => {
        cleanup();
        reject(new AiError("TIMEOUT", request.task));
      }, request.deadlineMs);
    }
    Promise.resolve()
      .then(run)
      .then(
        (value) => {
          cleanup();
          resolve(value);
        },
        (error: unknown) => {
          cleanup();
          reject(error instanceof AiError ? error : new AiError("UNAVAILABLE", request.task, { cause: error }));
        },
      );
  });
}

export function createFakeAiClient(handlers: Partial<Record<AiTask, FakeAiHandler>> = {}): FakeAiClient {
  const current: Record<AiTask, FakeAiHandler> = { ...DEFAULT_FAKE_HANDLERS, ...handlers };
  const calls: AiRequest<unknown>[] = [];

  return {
    provider: "fake",
    calls,
    callsFor: (task) => calls.filter((call) => call.task === task),
    setHandler(task, handler) {
      current[task] = handler;
    },
    async generate<T>(request: AiRequest<T>): Promise<T> {
      calls.push(request as AiRequest<unknown>);
      const handler = current[request.task];
      const raw = await settle(request, () => handler(request as AiRequest<unknown>));
      const parsed = request.schema.safeParse(raw);
      if (!parsed.success) throw new AiError("INVALID_OUTPUT", request.task);
      return parsed.data;
    },
  };
}

/** A handler that never settles: a provider that hangs (until the deadline or an abort). */
export const hangingHandler: FakeAiHandler = () => new Promise<never>(() => {});

/** A handler that fails like an unreachable provider. */
export const failingHandler =
  (code: "TIMEOUT" | "UNAVAILABLE" | "RATE_LIMITED" | "REFUSED" = "UNAVAILABLE"): FakeAiHandler =>
  (request) => {
    throw new AiError(code, request.task);
  };
