/**
 * Machine-readable error codes returned in API error responses.
 * Extend this union as new modules introduce new failure modes.
 */
export type ErrorCode =
  | "VALIDATION_ERROR"
  | "INVALID_JSON"
  | "PAYLOAD_TOO_LARGE"
  | "BAD_REQUEST"
  | "EMAIL_IN_USE"
  | "INVALID_CREDENTIALS"
  | "UNAUTHENTICATED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "MATCH_NOT_SIMULATED"
  | "SERVICE_UNAVAILABLE"
  | "SIMULATOR_UNAVAILABLE"
  | "TOO_MANY_REQUESTS"
  | "PREDICTION_EXISTS"
  | "OVER_STARTED"
  | "PREDICTION_NOT_OPEN"
  | "MATCH_NOT_LIVE"
  | "DUPLICATE_MESSAGE"
  | "MESSAGE_REJECTED"
  | "MODERATION_UNAVAILABLE"
  | "AI_UNAVAILABLE"
  | "INTERNAL_ERROR";

/** Shape of every error response body: `{ error: { code, message, details? } }`. */
export interface ErrorResponseBody {
  error: {
    code: ErrorCode;
    message: string;
    details?: unknown;
  };
}

/**
 * An expected, client-facing error. Its status, code, message and details
 * are sent to the client as-is, so they must never contain secrets or
 * internal information. Anything that is not an AppError becomes a generic
 * 500 response.
 */
export class AppError extends Error {
  readonly status: number;
  readonly code: ErrorCode;
  readonly details: unknown;
  /** Response headers sent with this error (e.g. WWW-Authenticate on 401). */
  readonly headers: Readonly<Record<string, string>> | undefined;

  constructor(
    status: number,
    code: ErrorCode,
    message: string,
    details?: unknown,
    options: { headers?: Readonly<Record<string, string>> } = {},
  ) {
    super(message);
    this.name = "AppError";
    this.status = status;
    this.code = code;
    this.details = details;
    this.headers = options.headers;
  }
}
