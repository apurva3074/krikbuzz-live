import type { ErrorRequestHandler, Response } from "express";
import { AppError, type ErrorCode, type ErrorResponseBody } from "../errors/AppError.js";

function sendError(
  res: Response,
  status: number,
  code: ErrorCode,
  message: string,
  details?: unknown,
): void {
  const body: ErrorResponseBody = { error: { code, message } };
  if (details !== undefined) body.error.details = details;
  res.status(status).json(body);
}

/** Errors raised by express.json() (body-parser) carry a `type` and `status`. */
interface BodyParserError extends Error {
  type: string;
  status: number;
}

function isBodyParserError(error: unknown): error is BodyParserError {
  return (
    error instanceof Error &&
    typeof (error as Partial<BodyParserError>).type === "string" &&
    typeof (error as Partial<BodyParserError>).status === "number"
  );
}

/**
 * Logs an unexpected error without leaking sensitive data. Prisma errors can
 * embed query arguments (e.g. a password hash) in their message, so for those
 * only the class name and error code are logged.
 */
function logUnexpectedError(error: unknown): void {
  if (error instanceof Error && error.name.startsWith("PrismaClient")) {
    const code = (error as { code?: unknown }).code;
    console.error(`[error] ${error.name}${typeof code === "string" ? ` (${code})` : ""}`);
    return;
  }
  console.error("[error] Unhandled error:", error);
}

/**
 * Central error handler. Every error response has the shape
 * `{ error: { code, message, details? } }`. Must be registered last.
 */
export const errorHandler: ErrorRequestHandler = (error, _req, res, next) => {
  if (res.headersSent) {
    next(error);
    return;
  }

  if (error instanceof AppError) {
    if (error.headers) res.set(error.headers);
    sendError(res, error.status, error.code, error.message, error.details);
    return;
  }

  if (isBodyParserError(error)) {
    if (error.type === "entity.parse.failed") {
      sendError(res, 400, "INVALID_JSON", "Request body is not valid JSON");
      return;
    }
    if (error.type === "entity.too.large") {
      sendError(res, 413, "PAYLOAD_TOO_LARGE", "Request body is too large");
      return;
    }
    if (error.status >= 400 && error.status < 500) {
      sendError(res, error.status, "BAD_REQUEST", "Request body could not be read");
      return;
    }
  }

  logUnexpectedError(error);
  sendError(res, 500, "INTERNAL_ERROR", "An unexpected error occurred");
};
