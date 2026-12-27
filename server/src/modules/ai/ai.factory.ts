/**
 * The process's AiClient from the validated environment: Claude, Groq,
 * Gemini, the fake, or none (AI features off). Constructing it makes no network call.
 */
import type { Env } from "../../config/env.schema.js";
import type { AiClient } from "./ai.client.js";
import { createAnthropicAiClient } from "./ai.anthropic.js";
import { createFakeAiClient } from "./ai.fake.js";
import { createGeminiAiClient } from "./ai.gemini.js";
import { createGroqAiClient } from "./ai.groq.js";

export type AiSettings = Pick<
  Env,
  | "AI_PROVIDER"
  | "ANTHROPIC_API_KEY"
  | "AI_MODEL"
  | "GROQ_API_KEY"
  | "GROQ_MODEL"
  | "GEMINI_API_KEY"
  | "GEMINI_MODEL"
  | "AI_TIMEOUT_MS"
  | "AI_MAX_RETRIES"
>;

export type AiProvider = "anthropic" | "groq" | "gemini" | "fake" | "off";

/**
 * The named provider; with none named, the first of "anthropic", "groq",
 * "gemini" whose key is set, else "off".
 */
export function resolveAiProvider(
  settings: Pick<AiSettings, "AI_PROVIDER" | "ANTHROPIC_API_KEY" | "GROQ_API_KEY" | "GEMINI_API_KEY">,
): AiProvider {
  if (settings.AI_PROVIDER !== undefined) return settings.AI_PROVIDER;
  if (settings.ANTHROPIC_API_KEY !== undefined) return "anthropic";
  if (settings.GROQ_API_KEY !== undefined) return "groq";
  if (settings.GEMINI_API_KEY !== undefined) return "gemini";
  return "off";
}

export function createAiClientFromEnv(settings: AiSettings): AiClient | null {
  switch (resolveAiProvider(settings)) {
    case "anthropic":
      // env.schema.ts guarantees the key when the provider is "anthropic"; a key alone also selects it.
      return createAnthropicAiClient({
        apiKey: settings.ANTHROPIC_API_KEY!,
        model: settings.AI_MODEL,
        timeoutMs: settings.AI_TIMEOUT_MS,
        maxRetries: settings.AI_MAX_RETRIES,
      });
    case "groq":
      // env.schema.ts guarantees the key when the provider is "groq"; a key alone also selects it.
      return createGroqAiClient({
        apiKey: settings.GROQ_API_KEY!,
        model: settings.GROQ_MODEL,
        timeoutMs: settings.AI_TIMEOUT_MS,
        maxRetries: settings.AI_MAX_RETRIES,
      });
    case "gemini":
      // env.schema.ts guarantees the key when the provider is "gemini"; a key alone also selects it.
      return createGeminiAiClient({
        apiKey: settings.GEMINI_API_KEY!,
        model: settings.GEMINI_MODEL,
        timeoutMs: settings.AI_TIMEOUT_MS,
        maxRetries: settings.AI_MAX_RETRIES,
      });
    case "fake":
      return createFakeAiClient();
    case "off":
      return null;
  }
}

/** One line for the startup log; never includes a key. */
export function describeAiProvider(settings: AiSettings): string {
  const provider = resolveAiProvider(settings);
  if (provider === "anthropic") return `AI: Claude (${settings.AI_MODEL}), timeout ${settings.AI_TIMEOUT_MS} ms, ${settings.AI_MAX_RETRIES} retries`;
  if (provider === "groq") return `AI: Groq (${settings.GROQ_MODEL}), timeout ${settings.AI_TIMEOUT_MS} ms, ${settings.AI_MAX_RETRIES} retries`;
  if (provider === "gemini") return `AI: Gemini (${settings.GEMINI_MODEL}), timeout ${settings.AI_TIMEOUT_MS} ms, ${settings.AI_MAX_RETRIES} retries`;
  if (provider === "fake") return "AI: fake provider (offline canned answers; development only)";
  return "AI: off (no ANTHROPIC_API_KEY, GROQ_API_KEY or GEMINI_API_KEY): no commentary, chat unmoderated, Ask the Match unavailable";
}
