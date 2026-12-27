/**
 * AiClient on any provider with an OpenAI-compatible Chat Completions API
 * (Groq, Gemini), through the official OpenAI SDK pointed at the provider's
 * endpoint. ai.groq.ts and ai.gemini.ts only name the endpoint.
 *
 * - Structured outputs: the request's Zod schema is sent as a strict
 *   `json_schema` response format (zodResponseFormat); the reply is parsed
 *   and validated against the same schema by the SDK
 *   (chat.completions.parse).
 * - Timeouts and retries: `timeoutMs` per attempt and `maxRetries` are the
 *   SDK's own (it retries connection errors, 408, 409, 429 and 5xx with
 *   backoff), so there is no retry loop here. A request's `deadlineMs`
 *   additionally bounds the whole call, retries included.
 * - Refusals: a `refusal` in the reply or a content-filter stop throws
 *   REFUSED. Output that was cut off (`length`), empty, or never matched the
 *   schema throws INVALID_OUTPUT and is never partially used. There is no
 *   server-side fallback model.
 * - Effort maps to `reasoning_effort` (low, medium or high). Reasoning is
 *   generated within `max_completion_tokens`.
 *
 * The API key is passed in explicitly (from the validated environment) and
 * never logged. Errors carry only a code.
 */
import OpenAI from "openai";
import { ContentFilterFinishReasonError, LengthFinishReasonError } from "openai/core/error";
import { zodResponseFormat } from "openai/helpers/zod";
import { AiError, type AiClient, type AiErrorCode, type AiRequest } from "./ai.client.js";

export interface OpenAiCompatibleClientOptions {
  apiKey: string;
  model: string;
  /** Per-attempt timeout (ms). */
  timeoutMs: number;
  /** SDK retries after the first attempt. */
  maxRetries: number;
  /** For tests: a preconfigured SDK client. */
  sdk?: OpenAI;
}

export interface OpenAiCompatibleProvider {
  /** For logs and AiClient.provider. */
  name: string;
  baseURL: string;
}

/** Groq's code for a reply that failed its JSON schema check (HTTP 400). */
const SCHEMA_FAILURE_CODE = "json_validate_failed";

function errorCode(error: unknown, deadlineHit: boolean): AiErrorCode {
  if (deadlineHit) return "TIMEOUT";
  if (error instanceof OpenAI.APIUserAbortError) return "ABORTED";
  if (error instanceof OpenAI.APIConnectionTimeoutError) return "TIMEOUT";
  if (error instanceof OpenAI.RateLimitError) return "RATE_LIMITED";
  if (error instanceof OpenAI.BadRequestError && error.code === SCHEMA_FAILURE_CODE) return "INVALID_OUTPUT";
  if (error instanceof OpenAI.APIError) return "UNAVAILABLE";
  if (error instanceof ContentFilterFinishReasonError) return "REFUSED";
  if (error instanceof LengthFinishReasonError) return "INVALID_OUTPUT";
  // parse() throws on JSON that is cut off or does not match the schema.
  return "INVALID_OUTPUT";
}

export function createOpenAiCompatibleClient(provider: OpenAiCompatibleProvider, options: OpenAiCompatibleClientOptions): AiClient {
  const sdk =
    options.sdk ??
    new OpenAI({ apiKey: options.apiKey, baseURL: provider.baseURL, timeout: options.timeoutMs, maxRetries: options.maxRetries });

  return {
    provider: provider.name,

    async generate<T>(request: AiRequest<T>): Promise<T> {
      const controller = new AbortController();
      let deadlineHit = false;
      const onAbort = () => controller.abort();
      if (request.signal?.aborted) throw new AiError("ABORTED", request.task);
      request.signal?.addEventListener("abort", onAbort, { once: true });
      const timer =
        request.deadlineMs === undefined
          ? undefined
          : setTimeout(() => {
              deadlineHit = true;
              controller.abort();
            }, request.deadlineMs);

      try {
        const response = await sdk.chat.completions.parse(
          {
            model: options.model,
            max_completion_tokens: request.maxTokens,
            reasoning_effort: request.effort,
            messages: [
              { role: "system", content: request.system },
              { role: "user", content: request.prompt },
            ],
            response_format: zodResponseFormat(request.schema, request.task),
          },
          { signal: controller.signal },
        );
        const choice = response.choices[0];
        if (choice === undefined) throw new AiError("INVALID_OUTPUT", request.task);
        if (choice.message.refusal) throw new AiError("REFUSED", request.task);
        if (choice.finish_reason !== "stop" || choice.message.parsed === null || choice.message.parsed === undefined) {
          // An empty reply or any other stop: never use partial output.
          throw new AiError("INVALID_OUTPUT", request.task);
        }
        return choice.message.parsed as T;
      } catch (error) {
        if (error instanceof AiError) throw error;
        throw new AiError(errorCode(error, deadlineHit), request.task, { cause: error });
      } finally {
        if (timer !== undefined) clearTimeout(timer);
        request.signal?.removeEventListener("abort", onAbort);
      }
    },
  };
}
