import type { RequestHandler } from "express";
import { z } from "zod";
import { AppError } from "../errors/AppError.js";

/**
 * Validates `req.body` against a Zod schema.
 *
 * On success, `req.body` is REPLACED with the parsed output, so handlers only
 * ever see normalised data (trimmed, lower-cased, unknown keys stripped).
 * On failure, responds 400 VALIDATION_ERROR with per-field messages. Zod's
 * flattened errors contain messages only, never the submitted values, so
 * passwords are not echoed back.
 */
export function validateBody(schema: z.ZodType): RequestHandler {
  return (req, _res, next) => {
    const result = schema.safeParse(req.body);

    if (!result.success) {
      throw new AppError(
        400,
        "VALIDATION_ERROR",
        "Request validation failed",
        z.flattenError(result.error),
      );
    }

    req.body = result.data;
    next();
  };
}
