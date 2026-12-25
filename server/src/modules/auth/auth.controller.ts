import type { Request, Response } from "express";
import type { SignupInput } from "./auth.schemas.js";
import * as authService from "./auth.service.js";
import type { AuthResponse } from "./auth.types.js";

/**
 * HTTP layer only: the body has already been validated and normalised by
 * validateBody(signupSchema). Express 5 forwards rejected promises to the
 * error handler, so no try/catch is needed here.
 */
export async function signup(
  req: Request<Record<string, never>, AuthResponse, SignupInput>,
  res: Response<AuthResponse>,
): Promise<void> {
  const result = await authService.signup(req.body);
  res.status(201).json(result);
}
