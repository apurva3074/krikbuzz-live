/**
 * AiClient on Claude, through the official Anthropic SDK.
 *
 * - Structured outputs: the request's Zod schema is sent as the output
 *   format and the reply is parsed and validated by the SDK
 *   (beta.messages.parse + betaZodOutputFormat).
 * - Timeouts and retries: `timeoutMs` per attempt and `maxRetries` are the
 *   SDK's own (it retries connection errors, 408, 409, 429 and 5xx with
 *   backoff), so there is no retry loop here. A request's `deadlineMs`
 *   additionally bounds the whole call, retries included.
 * - Refusals: server-side fallbacks ("default") let the API re-run a
 *   declined request on a fallback model; a request still refused, or whose
 *   output was cut off or never matched the schema, throws AiError.
 * - Effort is set per request (low for per-ball commentary and moderation).
 *   Thinking is left at the model's default (it cannot be disabled on the
 *   current models).
 *
 * The API key is passed in explicitly (from the validated environment) and
 * never logged. Errors carry only a code.
 */
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { AiError, type AiClient, type AiErrorCode, type AiRequest } from "./ai.client.js";

export interface AnthropicAiClientOptions {
  apiKey: string;
  model: string;
  /** Per-attempt timeout (ms). */
  timeoutMs: number;
  /** SDK retries after the first attempt. */
  maxRetries: number;
  /** For tests: a preconfigured SDK client. */
  sdk?: Anthropic;
}

/** Re-runs a refused request on a fallback model chosen by the API (by refusal category). */
const FALLBACK_BETA = "server-side-fallback-2026-07-01";

function errorCode(error: unknown, deadlineHit: boolean): AiErrorCode {
  if (deadlineHit) return "TIMEOUT";
  if (error instanceof Anthropic.APIUserAbortError) return "ABORTED";
  if (error instanceof Anthropic.APIConnectionTimeoutError) return "TIMEOUT";
  if (error instanceof Anthropic.RateLimitError) return "RATE_LIMITED";
  if (error instanceof Anthropic.APIError) return "UNAVAILABLE";
  // parse() throws on JSON that is cut off or does not match the schema.
  return "INVALID_OUTPUT";
}

export function createAnthropicAiClient(options: AnthropicAiClientOptions): AiClient {
  const sdk = options.sdk ?? new Anthropic({ apiKey: options.apiKey, timeout: options.timeoutMs, maxRetries: options.maxRetries });

  return {
    provider: "anthropic",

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
        const response = await sdk.beta.messages.parse(
          {
            model: options.model,
            max_tokens: request.maxTokens,
            system: request.system,
            messages: [{ role: "user", content: request.prompt }],
            output_config: { effort: request.effort, format: betaZodOutputFormat(request.schema) },
            betas: [FALLBACK_BETA],
            fallbacks: "default",
          },
          { signal: controller.signal },
        );
        if (response.stop_reason === "refusal") throw new AiError("REFUSED", request.task);
        if (response.stop_reason !== "end_turn" || response.parsed_output === null || response.parsed_output === undefined) {
          // max_tokens, schema_enforcement_failed or an empty reply: never use partial output.
          throw new AiError("INVALID_OUTPUT", request.task);
        }
        return response.parsed_output as T;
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
