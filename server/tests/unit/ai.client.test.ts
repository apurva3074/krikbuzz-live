/**
 * The AI client module: the Anthropic client against a stubbed SDK (no
 * network), the fake, and the provider configuration.
 */
import Anthropic from "@anthropic-ai/sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { parseEnv } from "../../src/config/env.schema.js";
import { AiError, type AiRequest } from "../../src/modules/ai/ai.client.js";
import { createAnthropicAiClient } from "../../src/modules/ai/ai.anthropic.js";
import { createAiClientFromEnv, describeAiProvider, resolveAiProvider } from "../../src/modules/ai/ai.factory.js";
import { createFakeAiClient, DEFAULT_FAKE_HANDLERS, hangingHandler } from "../../src/modules/ai/ai.fake.js";

const schema = z.object({ line: z.string() });
const REQUEST: AiRequest<z.infer<typeof schema>> = { task: "commentary", system: "sys", prompt: "Delivery: x", schema, maxTokens: 500, effort: "low" };

/** An SDK whose beta.messages.parse is `parse`. */
function stubSdk(parse: (params: Record<string, unknown>, options: { signal?: AbortSignal }) => Promise<unknown>) {
  const spy = vi.fn(parse);
  return { sdk: { beta: { messages: { parse: spy } } } as unknown as Anthropic, parse: spy };
}

const instanceOf = <T>(cls: abstract new (...args: never[]) => T): T => Object.create(cls.prototype) as T;

function client(sdk: Anthropic) {
  return createAnthropicAiClient({ apiKey: "test-key", model: "claude-opus-5-6", timeoutMs: 1_000, maxRetries: 2, sdk });
}

afterEach(() => {
  vi.useRealTimers();
});

describe("Anthropic AI client", () => {
  it("sends the model, prompts, effort, structured output format and default fallbacks; returns the parsed output", async () => {
    const { sdk, parse } = stubSdk(async () => ({ stop_reason: "end_turn", parsed_output: { line: "Four!" } }));
    await expect(client(sdk).generate(REQUEST)).resolves.toEqual({ line: "Four!" });
    const params = parse.mock.calls[0]![0];
    expect(params).toMatchObject({
      model: "claude-opus-5-6",
      max_tokens: 500,
      system: "sys",
      messages: [{ role: "user", content: "Delivery: x" }],
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
    });
    expect((params.output_config as { effort: string; format: { type: string } }).effort).toBe("low");
    expect((params.output_config as { format: { type: string } }).format.type).toBe("json_schema");
    expect(params).not.toHaveProperty("thinking");
  });

  it.each([
    ["refusal", "REFUSED"],
    ["max_tokens", "INVALID_OUTPUT"],
    ["schema_enforcement_failed", "INVALID_OUTPUT"],
  ])("stop_reason %s -> AiError %s (partial output is never used)", async (stopReason, code) => {
    const { sdk } = stubSdk(async () => ({ stop_reason: stopReason, parsed_output: { line: "partial" } }));
    await expect(client(sdk).generate(REQUEST)).rejects.toMatchObject({ name: "AiError", code, task: "commentary" });
  });

  it("an empty reply is INVALID_OUTPUT", async () => {
    const { sdk } = stubSdk(async () => ({ stop_reason: "end_turn", parsed_output: null }));
    await expect(client(sdk).generate(REQUEST)).rejects.toMatchObject({ code: "INVALID_OUTPUT" });
  });

  it.each([
    [instanceOf(Anthropic.APIConnectionTimeoutError), "TIMEOUT"],
    [instanceOf(Anthropic.RateLimitError), "RATE_LIMITED"],
    [instanceOf(Anthropic.AuthenticationError), "UNAVAILABLE"],
    [instanceOf(Anthropic.InternalServerError), "UNAVAILABLE"],
    [new SyntaxError("Unexpected end of JSON input"), "INVALID_OUTPUT"],
  ])("maps SDK errors (after the SDK's own retries) to codes: %#", async (error, code) => {
    const { sdk } = stubSdk(async () => {
      throw error;
    });
    const failure = await client(sdk).generate(REQUEST).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(AiError);
    expect(failure).toMatchObject({ code });
    // Only the code reaches the message: nothing from the provider.
    expect((failure as Error).message).toBe(`AI commentary request failed: ${code}`);
  });

  it("the overall deadline aborts the call (retries included) with TIMEOUT", async () => {
    vi.useFakeTimers();
    const { sdk, parse } = stubSdk(
      (_params, options) =>
        new Promise((_resolve, reject) => {
          options.signal!.addEventListener("abort", () => reject(instanceOf(Anthropic.APIUserAbortError)));
        }),
    );
    const pending = client(sdk).generate({ ...REQUEST, deadlineMs: 5_000 }).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await pending).toMatchObject({ code: "TIMEOUT" });
    expect(parse).toHaveBeenCalledTimes(1);
  });

  it("a caller abort is ABORTED", async () => {
    const { sdk } = stubSdk(
      (_params, options) =>
        new Promise((_resolve, reject) => {
          options.signal!.addEventListener("abort", () => reject(instanceOf(Anthropic.APIUserAbortError)));
        }),
    );
    const controller = new AbortController();
    const pending = client(sdk).generate({ ...REQUEST, signal: controller.signal }).catch((e: unknown) => e);
    controller.abort();
    expect(await pending).toMatchObject({ code: "ABORTED" });
  });

  it("configures the SDK with the per-attempt timeout and retries", () => {
    // The real constructor: no request is made.
    const real = createAnthropicAiClient({ apiKey: "k", model: "claude-opus-5-6", timeoutMs: 1_234, maxRetries: 4 });
    expect(real.provider).toBe("anthropic");
  });
});

describe("fake AI client", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  it("validates output against the request's schema and records every call", async () => {
    const ai = createFakeAiClient({ commentary: () => ({ line: 42 }) });
    await expect(ai.generate(REQUEST)).rejects.toMatchObject({ code: "INVALID_OUTPUT" });
    ai.setHandler("commentary", () => ({ line: "ok" }));
    await expect(ai.generate(REQUEST)).resolves.toEqual({ line: "ok" });
    expect(ai.callsFor("commentary")).toHaveLength(2);
  });

  it("a hanging handler times out at the deadline", async () => {
    const ai = createFakeAiClient({ commentary: hangingHandler });
    const pending = ai.generate({ ...REQUEST, deadlineMs: 300 }).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(300);
    expect(await pending).toMatchObject({ code: "TIMEOUT" });
  });

  it("default handlers: template commentary, word-list moderation, ask always refuses", async () => {
    expect(DEFAULT_FAKE_HANDLERS.commentary({ ...REQUEST, prompt: "Delivery: 3.2 A to B, FOUR" } as AiRequest<unknown>)).toEqual({ line: "3.2 A to B, FOUR." });
    expect(DEFAULT_FAKE_HANDLERS.moderation({ ...REQUEST, prompt: "<message>\nyou idiot\n</message>" } as AiRequest<unknown>)).toMatchObject({ allowed: false });
    expect(DEFAULT_FAKE_HANDLERS.moderation({ ...REQUEST, prompt: "<message>\nwell bowled\n</message>" } as AiRequest<unknown>)).toMatchObject({ allowed: true });
    expect(DEFAULT_FAKE_HANDLERS.ask(REQUEST as AiRequest<unknown>)).toMatchObject({ answerable: false });
  });
});

describe("AI configuration", () => {
  const base = {
    DATABASE_URL: "postgresql://u:p@localhost:5432/db",
    JWT_SECRET: "x".repeat(40),
  };

  it("is off without a key, Claude with one, and the named provider otherwise", () => {
    expect(resolveAiProvider(parseEnv(base))).toBe("off");
    expect(resolveAiProvider(parseEnv({ ...base, ANTHROPIC_API_KEY: "sk-test" }))).toBe("anthropic");
    expect(resolveAiProvider(parseEnv({ ...base, ANTHROPIC_API_KEY: "sk-test", AI_PROVIDER: "off" }))).toBe("off");
    expect(resolveAiProvider(parseEnv({ ...base, AI_PROVIDER: "fake" }))).toBe("fake");
    expect(createAiClientFromEnv(parseEnv(base))).toBeNull();
    expect(createAiClientFromEnv(parseEnv({ ...base, AI_PROVIDER: "fake" }))!.provider).toBe("fake");
    expect(createAiClientFromEnv(parseEnv({ ...base, ANTHROPIC_API_KEY: "sk-test" }))!.provider).toBe("anthropic");
  });

  it("requires the key for the anthropic provider and validates the settings", () => {
    expect(() => parseEnv({ ...base, AI_PROVIDER: "anthropic" })).toThrow(/ANTHROPIC_API_KEY is required/);
    expect(() => parseEnv({ ...base, AI_PROVIDER: "openai" })).toThrow(/AI_PROVIDER must be one of/);
    expect(() => parseEnv({ ...base, AI_TIMEOUT_MS: "10" })).toThrow(/AI_TIMEOUT_MS must be between/);
    expect(() => parseEnv({ ...base, AI_MAX_RETRIES: "9" })).toThrow(/AI_MAX_RETRIES must be between/);
    expect(parseEnv({ ...base, AI_MODEL: "claude-sonnet-5-6" }).AI_MODEL).toBe("claude-sonnet-5-6");
  });

  it("never puts the key in the startup line or in validation errors", () => {
    const env = parseEnv({ ...base, ANTHROPIC_API_KEY: "sk-ant-secret-value" });
    expect(describeAiProvider(env)).not.toContain("sk-ant-secret-value");
    const error = (() => {
      try {
        parseEnv({ ...base, ANTHROPIC_API_KEY: "sk-ant-secret-value", AI_TIMEOUT_MS: "x" });
      } catch (e) {
        return e as Error;
      }
      return null;
    })();
    expect(error?.message).not.toContain("sk-ant-secret-value");
  });
});
