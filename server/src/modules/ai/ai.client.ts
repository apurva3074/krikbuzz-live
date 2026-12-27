/**
 * The AI client every AI feature uses (commentary, chat moderation, Ask the
 * Match). One method: generate() sends a system prompt and a user prompt and
 * returns output validated against a Zod schema, or throws AiError.
 *
 * Implementations:
 * - ai.anthropic.ts: Claude through the official Anthropic SDK (structured
 *   outputs, per-attempt timeout, SDK retries, an optional overall deadline).
 * - ai.fake.ts: in-process and deterministic, for tests and offline
 *   development. Never touches the network.
 *
 * Callers never see provider errors or response text in AiError messages,
 * only a code, so nothing from a prompt or a key can reach a log or a client.
 */
import type { z } from "zod";

/** What a request is for: lets the fake answer per feature and logs say which feature failed. */
export type AiTask = "commentary" | "moderation" | "ask";

export type AiEffort = "low" | "medium" | "high";

export interface AiRequest<T> {
  task: AiTask;
  /** Stable instructions (identical across requests of a task, so they can be cached). */
  system: string;
  /** The request-specific content. Untrusted input must be delimited and described as data in `system`. */
  prompt: string;
  /** The output shape; the response is validated against it. */
  schema: z.ZodType<T>;
  maxTokens: number;
  effort: AiEffort;
  /**
   * Overall deadline for this call, retries included (ms). Without it the
   * call may take up to the client's timeout * (retries + 1).
   */
  deadlineMs?: number;
  /** Aborts the call (e.g. the job was cancelled). */
  signal?: AbortSignal;
}

export type AiErrorCode =
  /** The deadline passed or a request timed out (after retries). */
  | "TIMEOUT"
  /** Rate limited by the provider (after retries). */
  | "RATE_LIMITED"
  /** Authentication, connection or server errors (after retries). */
  | "UNAVAILABLE"
  /** The model declined to answer. */
  | "REFUSED"
  /** The output was cut off, empty, or did not match the schema. */
  | "INVALID_OUTPUT"
  /** The caller aborted. */
  | "ABORTED";

export class AiError extends Error {
  constructor(
    readonly code: AiErrorCode,
    readonly task: AiTask,
    options?: { cause?: unknown },
  ) {
    super(`AI ${task} request failed: ${code}`, options);
    this.name = "AiError";
  }
}

export interface AiClient {
  /** "anthropic" or "fake"; for logs. */
  readonly provider: string;
  generate<T>(request: AiRequest<T>): Promise<T>;
}
