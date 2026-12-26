/**
 * Error codes the backend currently sends (server/src/errors/AppError.ts).
 * Clients must still tolerate codes not listed here.
 */
export type KnownApiErrorCode =
  | 'VALIDATION_ERROR'
  | 'INVALID_JSON'
  | 'PAYLOAD_TOO_LARGE'
  | 'BAD_REQUEST'
  | 'EMAIL_IN_USE'
  | 'INVALID_CREDENTIALS'
  | 'UNAUTHENTICATED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'MATCH_NOT_SIMULATED'
  | 'SERVICE_UNAVAILABLE'
  | 'SIMULATOR_UNAVAILABLE'
  | 'INTERNAL_ERROR'

/** Body of every backend error response: `{ error: { code, message, details? } }`. */
export interface ApiErrorBody {
  error: {
    code: string
    message: string
    details?: unknown
  }
}
