/**
 * AiClient on Google Gemini: the OpenAI-compatible client
 * (ai.openai-compatible.ts) pointed at the Gemini API's OpenAI-compatible
 * endpoint, which accepts zodResponseFormat structured outputs.
 */
import type { AiClient } from "./ai.client.js";
import { createOpenAiCompatibleClient, type OpenAiCompatibleClientOptions } from "./ai.openai-compatible.js";

export const GEMINI_BASE_URL = "https://generativelanguage.googleapis.com/v1beta/openai/";

export type GeminiAiClientOptions = OpenAiCompatibleClientOptions;

export function createGeminiAiClient(options: GeminiAiClientOptions): AiClient {
  return createOpenAiCompatibleClient({ name: "gemini", baseURL: GEMINI_BASE_URL }, options);
}
