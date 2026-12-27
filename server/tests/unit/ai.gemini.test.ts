/**
 * The Gemini AI client (the OpenAI-compatible client on Gemini's endpoint)
 * against a stubbed OpenAI SDK (no network), and the Gemini provider
 * configuration. The shared request/error behaviour is covered in
 * ai.groq.test.ts.
 */
import OpenAI from "openai";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { parseEnv } from "../../src/config/env.schema.js";
import type { AiRequest } from "../../src/modules/ai/ai.client.js";
import { createAiClientFromEnv, describeAiProvider, resolveAiProvider } from "../../src/modules/ai/ai.factory.js";
import { createGeminiAiClient, GEMINI_BASE_URL } from "../../src/modules/ai/ai.gemini.js";

const schema = z.object({ allowed: z.boolean(), reason: z.string().nullable() });
const REQUEST: AiRequest<z.infer<typeof schema>> = { task: "moderation", system: "sys", prompt: "<message>\nhi\n</message>", schema, maxTokens: 2_000, effort: "low" };

function stubSdk(parse: (params: Record<string, unknown>) => Promise<unknown>) {
  const spy = vi.fn(parse);
  return { sdk: { chat: { completions: { parse: spy } } } as unknown as OpenAI, parse: spy };
}

const ok = (parsed: unknown, finishReason = "stop") => ({
  choices: [{ index: 0, finish_reason: finishReason, message: { role: "assistant", content: JSON.stringify(parsed), refusal: null, parsed } }],
});

function client(sdk: OpenAI) {
  return createGeminiAiClient({ apiKey: "test-key", model: "gemini-3.5-flash-lite", timeoutMs: 1_000, maxRetries: 2, sdk });
}

describe("Gemini AI client", () => {
  it("uses Gemini's OpenAI-compatible endpoint", () => {
    expect(GEMINI_BASE_URL).toBe("https://generativelanguage.googleapis.com/v1beta/openai/");
    // The real constructor: no request is made.
    expect(createGeminiAiClient({ apiKey: "k", model: "gemini-3.5-flash-lite", timeoutMs: 1_000, maxRetries: 0 }).provider).toBe("gemini");
  });

  it("sends the model, prompts, effort and a strict json_schema (null as a type array); returns the parsed output", async () => {
    const { sdk, parse } = stubSdk(async () => ok({ allowed: true, reason: null }));
    await expect(client(sdk).generate(REQUEST)).resolves.toEqual({ allowed: true, reason: null });
    const params = parse.mock.calls[0]![0];
    expect(params).toMatchObject({
      model: "gemini-3.5-flash-lite",
      max_completion_tokens: 2_000,
      reasoning_effort: "low",
      messages: [
        { role: "system", content: "sys" },
        { role: "user", content: "<message>\nhi\n</message>" },
      ],
    });
    const jsonSchema = (params.response_format as { json_schema: { strict: boolean; schema: { properties: Record<string, { type: unknown }> } } }).json_schema;
    expect(jsonSchema.strict).toBe(true);
    // Gemini ignores anyOf next to a sibling type; null must be a type array.
    expect(jsonSchema.schema.properties.reason).toEqual({ type: ["string", "null"] });
  });

  it("a 429 (RESOURCE_EXHAUSTED) is RATE_LIMITED; a safety stop is REFUSED", async () => {
    const rateLimited = stubSdk(async () => {
      throw Object.create(OpenAI.RateLimitError.prototype);
    });
    await expect(client(rateLimited.sdk).generate(REQUEST)).rejects.toMatchObject({ code: "RATE_LIMITED", task: "moderation" });
    const { ContentFilterFinishReasonError } = await import("openai/core/error");
    const filtered = stubSdk(async () => {
      throw new ContentFilterFinishReasonError();
    });
    await expect(client(filtered.sdk).generate(REQUEST)).rejects.toMatchObject({ code: "REFUSED" });
  });
});

describe("Gemini configuration", () => {
  const base = {
    DATABASE_URL: "postgresql://u:p@localhost:5432/db",
    JWT_SECRET: "x".repeat(40),
  };

  it("a Gemini key alone selects Gemini; Anthropic and Groq keys come first when no provider is named", () => {
    expect(resolveAiProvider(parseEnv({ ...base, GEMINI_API_KEY: "AIza-test" }))).toBe("gemini");
    expect(resolveAiProvider(parseEnv({ ...base, GEMINI_API_KEY: "AIza-test", GROQ_API_KEY: "gsk-test" }))).toBe("groq");
    expect(resolveAiProvider(parseEnv({ ...base, GEMINI_API_KEY: "AIza-test", GROQ_API_KEY: "gsk-test", AI_PROVIDER: "gemini" }))).toBe("gemini");
    expect(createAiClientFromEnv(parseEnv({ ...base, GEMINI_API_KEY: "AIza-test" }))!.provider).toBe("gemini");
  });

  it("requires the key for the gemini provider and validates the model", () => {
    expect(() => parseEnv({ ...base, AI_PROVIDER: "gemini" })).toThrow(/GEMINI_API_KEY is required/);
    expect(parseEnv(base).GEMINI_MODEL).toBe("gemini-3.5-flash-lite");
    expect(parseEnv({ ...base, GEMINI_MODEL: "gemini-3.8-flash" }).GEMINI_MODEL).toBe("gemini-3.8-flash");
    expect(() => parseEnv({ ...base, GEMINI_MODEL: "models/gemini x" })).toThrow(/GEMINI_MODEL must be a model id/);
  });

  it("never puts the key in the startup line", () => {
    const env = parseEnv({ ...base, GEMINI_API_KEY: "AIza-secret-value" });
    expect(describeAiProvider(env)).toBe("AI: Gemini (gemini-3.5-flash-lite), timeout 20000 ms, 2 retries");
  });
});
