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

  constructor(status: number, code: ErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = "AppError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}
