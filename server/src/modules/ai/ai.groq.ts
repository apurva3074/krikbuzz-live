/**
 * AiClient on Groq: the OpenAI-compatible client (ai.openai-compatible.ts)
 * pointed at Groq's endpoint. Strict structured outputs are enforced by Groq
 * on openai/gpt-oss-20b and openai/gpt-oss-120b.
 */
import type { AiClient } from "./ai.client.js";
import { createOpenAiCompatibleClient, type OpenAiCompatibleClientOptions } from "./ai.openai-compatible.js";

export const GROQ_BASE_URL = "https://api.groq.com/openai/v1";

export type GroqAiClientOptions = OpenAiCompatibleClientOptions;

export function createGroqAiClient(options: GroqAiClientOptions): AiClient {
  return createOpenAiCompatibleClient({ name: "groq", baseURL: GROQ_BASE_URL }, options);
}
