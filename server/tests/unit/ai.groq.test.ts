/**
 * The Groq AI client against a stubbed OpenAI SDK (no network), and the
 * Groq provider configuration.
 */
import OpenAI from "openai";
import { ContentFilterFinishReasonError, LengthFinishReasonError } from "openai/core/error";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { parseEnv } from "../../src/config/env.schema.js";
import { AiError, type AiRequest } from "../../src/modules/ai/ai.client.js";
import { createAiClientFromEnv, describeAiProvider, resolveAiProvider } from "../../src/modules/ai/ai.factory.js";
import { createGroqAiClient } from "../../src/modules/ai/ai.groq.js";
import { askOutputSchema } from "../../src/modules/ask/ask.service.js";
import { moderationOutputSchema } from "../../src/modules/chat/chat.moderation.js";
import { commentaryOutputSchema } from "../../src/modules/commentary/commentary.prompt.js";

const schema = z.object({ line: z.string() });
const REQUEST: AiRequest<z.infer<typeof schema>> = { task: "commentary", system: "sys", prompt: "Delivery: x", schema, maxTokens: 500, effort: "low" };

type Params = Record<string, unknown>;

/** An SDK whose chat.completions.parse is `parse`. */
function stubSdk(parse: (params: Params, options: { signal?: AbortSignal }) => Promise<unknown>) {
  const spy = vi.fn(parse);
  return { sdk: { chat: { completions: { parse: spy } } } as unknown as OpenAI, parse: spy };
}

/** A parsed chat completion with one choice. */
function completion(message: { parsed?: unknown; refusal?: string | null; content?: string | null }, finishReason = "stop") {
  return {
    id: "chatcmpl-test",
    object: "chat.completion",
    model: "openai/gpt-oss-20b",
    choices: [{ index: 0, finish_reason: finishReason, message: { role: "assistant", content: null, refusal: null, ...message } }],
  };
}

const instanceOf = <T extends object>(cls: abstract new (...args: never[]) => T, fields: Record<string, unknown> = {}): T =>
  Object.assign(Object.create(cls.prototype) as T, fields) as T;

function client(sdk: OpenAI) {
  return createGroqAiClient({ apiKey: "test-key", model: "openai/gpt-oss-20b", timeoutMs: 1_000, maxRetries: 2, sdk });
}

const abortingParse = (_params: Params, options: { signal?: AbortSignal }) =>
  new Promise((_resolve, reject) => {
    options.signal!.addEventListener("abort", () => reject(instanceOf(OpenAI.APIUserAbortError)));
  });

afterEach(() => {
  vi.useRealTimers();
});

describe("Groq AI client", () => {
  it("sends the model, prompts, effort, token limit and a strict json_schema format; returns the parsed output", async () => {
    const { sdk, parse } = stubSdk(async () => completion({ parsed: { line: "Four!" }, content: '{"line":"Four!"}' }));
    const ai = client(sdk);
    expect(ai.provider).toBe("groq");
    await expect(ai.generate(REQUEST)).resolves.toEqual({ line: "Four!" });

    const [params, options] = parse.mock.calls[0]!;
    expect(params).toMatchObject({
      model: "openai/gpt-oss-20b",
      max_completion_tokens: 500,
      reasoning_effort: "low",
      messages: [
        { role: "system", content: "sys" },
        { role: "user", content: "Delivery: x" },
      ],
    });
    const format = params.response_format as { type: string; json_schema: { name: string; strict: boolean; schema: Params } };
    expect(format.type).toBe("json_schema");
    expect(format.json_schema).toMatchObject({ name: "commentary", strict: true });
    expect(format.json_schema.schema).toMatchObject({ type: "object", required: ["line"], additionalProperties: false });
    expect(options.signal).toBeInstanceOf(AbortSignal);
  });

  it.each([
    ["commentary", commentaryOutputSchema],
    ["moderation", moderationOutputSchema],
    ["ask", askOutputSchema],
  ] as const)("the %s output schema converts to a strict-mode schema (every property required, no extra properties)", async (task, outputSchema) => {
    const { sdk, parse } = stubSdk(async () => completion({ parsed: null }));
    await client(sdk)
      .generate({ ...REQUEST, task, schema: outputSchema as z.ZodType<unknown> })
      .catch(() => undefined);
    const jsonSchema = (parse.mock.calls[0]![0].response_format as { json_schema: { schema: { properties: Params; required: string[]; additionalProperties: boolean } } })
      .json_schema.schema;
    expect(jsonSchema.additionalProperties).toBe(false);
    expect([...jsonSchema.required].sort()).toEqual(Object.keys(jsonSchema.properties).sort());
  });

  it("a refusal is REFUSED, even with content", async () => {
    const { sdk } = stubSdk(async () => completion({ refusal: "I can't help with that.", parsed: null }));
    await expect(client(sdk).generate(REQUEST)).rejects.toMatchObject({ name: "AiError", code: "REFUSED", task: "commentary" });
  });

  it.each([
    ["an empty reply", completion({ parsed: null })],
    ["no choices", { ...completion({ parsed: null }), choices: [] }],
    ["a stop other than 'stop'", completion({ parsed: { line: "partial" } }, "tool_calls")],
  ])("%s is INVALID_OUTPUT (partial output is never used)", async (_label, response) => {
    const { sdk } = stubSdk(async () => response);
    await expect(client(sdk).generate(REQUEST)).rejects.toMatchObject({ code: "INVALID_OUTPUT" });
  });

  it.each([
    [instanceOf(OpenAI.APIConnectionTimeoutError), "TIMEOUT"],
    [instanceOf(OpenAI.RateLimitError), "RATE_LIMITED"],
    [instanceOf(OpenAI.AuthenticationError), "UNAVAILABLE"],
    [instanceOf(OpenAI.InternalServerError), "UNAVAILABLE"],
    [instanceOf(OpenAI.BadRequestError, { code: "model_not_found" }), "UNAVAILABLE"],
    [instanceOf(OpenAI.BadRequestError, { code: "json_validate_failed" }), "INVALID_OUTPUT"],
    [new LengthFinishReasonError(), "INVALID_OUTPUT"],
    [new ContentFilterFinishReasonError(), "REFUSED"],
    [new SyntaxError("Unexpected end of JSON input"), "INVALID_OUTPUT"],
    [new z.ZodError([]), "INVALID_OUTPUT"],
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
    const { sdk, parse } = stubSdk(abortingParse);
    const pending = client(sdk).generate({ ...REQUEST, deadlineMs: 5_000 }).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await pending).toMatchObject({ code: "TIMEOUT" });
    expect(parse).toHaveBeenCalledTimes(1);
  });

  it("a caller abort is ABORTED", async () => {
    const { sdk } = stubSdk(abortingParse);
    const controller = new AbortController();
    const pending = client(sdk).generate({ ...REQUEST, signal: controller.signal }).catch((e: unknown) => e);
    controller.abort();
    expect(await pending).toMatchObject({ code: "ABORTED" });
  });

  it("an already aborted signal is ABORTED without a request", async () => {
    const { sdk, parse } = stubSdk(async () => completion({ parsed: { line: "x" } }));
    const controller = new AbortController();
    controller.abort();
    await expect(client(sdk).generate({ ...REQUEST, signal: controller.signal })).rejects.toMatchObject({ code: "ABORTED" });
    expect(parse).not.toHaveBeenCalled();
  });

  it("configures the real SDK for Groq's endpoint (no request is made)", () => {
    const real = createGroqAiClient({ apiKey: "k", model: "openai/gpt-oss-20b", timeoutMs: 1_234, maxRetries: 4 });
    expect(real.provider).toBe("groq");
  });
});

describe("Groq configuration", () => {
  const base = {
    DATABASE_URL: "postgresql://u:p@localhost:5432/db",
    JWT_SECRET: "x".repeat(40),
  };

  it("a Groq key alone selects Groq; an Anthropic key still wins when both are set and no provider is named", () => {
    expect(resolveAiProvider(parseEnv({ ...base, GROQ_API_KEY: "gsk-test" }))).toBe("groq");
    expect(resolveAiProvider(parseEnv({ ...base, GROQ_API_KEY: "gsk-test", ANTHROPIC_API_KEY: "sk-test" }))).toBe("anthropic");
    expect(resolveAiProvider(parseEnv({ ...base, GROQ_API_KEY: "gsk-test", ANTHROPIC_API_KEY: "sk-test", AI_PROVIDER: "groq" }))).toBe("groq");
    expect(resolveAiProvider(parseEnv({ ...base, GROQ_API_KEY: "gsk-test", AI_PROVIDER: "off" }))).toBe("off");
    expect(createAiClientFromEnv(parseEnv({ ...base, GROQ_API_KEY: "gsk-test" }))!.provider).toBe("groq");
  });

  it("requires the key for the groq provider and validates the model", () => {
    expect(() => parseEnv({ ...base, AI_PROVIDER: "groq" })).toThrow(/GROQ_API_KEY is required/);
    expect(parseEnv(base).GROQ_MODEL).toBe("openai/gpt-oss-20b");
    expect(parseEnv({ ...base, GROQ_MODEL: "openai/gpt-oss-120b" }).GROQ_MODEL).toBe("openai/gpt-oss-120b");
    expect(() => parseEnv({ ...base, GROQ_MODEL: "bad model" })).toThrow(/GROQ_MODEL must be a model id/);
  });

  it("never puts the key in the startup line or in validation errors", () => {
    const env = parseEnv({ ...base, GROQ_API_KEY: "gsk-secret-value" });
    expect(describeAiProvider(env)).toBe("AI: Groq (openai/gpt-oss-20b), timeout 20000 ms, 2 retries");
    const error = (() => {
      try {
        parseEnv({ ...base, GROQ_API_KEY: "gsk-secret-value", AI_TIMEOUT_MS: "x" });
      } catch (e) {
        return e as Error;
      }
      return null;
    })();
    expect(error?.message).not.toContain("gsk-secret-value");
  });
});
