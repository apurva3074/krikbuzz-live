import type { RequestHandler } from "express";
import { AppError } from "../errors/AppError.js";

/** Catch-all for unmatched routes: 404 in the standard error format. */
export const notFound: RequestHandler = () => {
  throw new AppError(404, "NOT_FOUND", "Route not found");
};
