/**
 * The process's AiClient from the validated environment: Claude, the fake,
 * or none (AI features off). Constructing it makes no network call.
 */
import type { Env } from "../../config/env.schema.js";
import type { AiClient } from "./ai.client.js";
import { createAnthropicAiClient } from "./ai.anthropic.js";
import { createFakeAiClient } from "./ai.fake.js";

export type AiSettings = Pick<Env, "AI_PROVIDER" | "ANTHROPIC_API_KEY" | "AI_MODEL" | "AI_TIMEOUT_MS" | "AI_MAX_RETRIES">;

/** "anthropic" when a key is set and no provider is named, otherwise the named one, else "off". */
export function resolveAiProvider(settings: Pick<AiSettings, "AI_PROVIDER" | "ANTHROPIC_API_KEY">): "anthropic" | "fake" | "off" {
  return settings.AI_PROVIDER ?? (settings.ANTHROPIC_API_KEY === undefined ? "off" : "anthropic");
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
    case "fake":
      return createFakeAiClient();
    case "off":
      return null;
  }
}

/** One line for the startup log; never includes the key. */
export function describeAiProvider(settings: AiSettings): string {
  const provider = resolveAiProvider(settings);
  if (provider === "anthropic") return `AI: Claude (${settings.AI_MODEL}), timeout ${settings.AI_TIMEOUT_MS} ms, ${settings.AI_MAX_RETRIES} retries`;
  if (provider === "fake") return "AI: fake provider (offline canned answers; development only)";
  return "AI: off (no ANTHROPIC_API_KEY): no commentary, chat unmoderated, Ask the Match unavailable";
}
