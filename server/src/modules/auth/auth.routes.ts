import { type RequestHandler, Router } from "express";
import { authenticate } from "../../middleware/authenticate.js";
import { validateBody } from "../../middleware/validate.js";
import { addressKey, clientAddress } from "../realtime/realtime.client-address.js";
import * as authController from "./auth.controller.js";
import type { LoginRateLimiter } from "./auth.rate-limit.js";
import { type LoginInput, loginSchema, signupSchema } from "./auth.schemas.js";
import * as authService from "./auth.service.js";

export interface AuthRouterDeps {
  /** Failed-login limits (per email + address, address and email). */
  loginRateLimiter: LoginRateLimiter;
  /**
   * Proxies in front of the server that append to X-Forwarded-For
   * (WS_TRUSTED_PROXY_HOPS): the client address is read exactly as the
   * WebSocket limits read it (realtime.client-address.ts). 0 = the socket's peer.
   */
  trustedProxyHops: number;
  /** The credential check; defaults to authService.login. */
  login?: typeof authService.login;
}

/**
 * /api/auth/*. Login is rate-limited on failures (auth.rate-limit.ts);
 * signup deliberately has no per-address limit.
 */
export function createAuthRouter(deps: AuthRouterDeps): Router {
  const router = Router();
  const login = deps.login ?? authService.login;

  /** Body already validated and normalised by validateBody(loginSchema). */
  const loginHandler: RequestHandler = async (req, res) => {
    const input = req.body as LoginInput;
    const address = addressKey(clientAddress(req, deps.trustedProxyHops));
    // Refused (429) before any database read, identically for every email.
    const attempt = deps.loginRateLimiter.begin(input.email, address);
    let result;
    try {
      result = await login(input);
    } catch (error) {
      const wrongCredentials = error instanceof Error && (error as { code?: unknown }).code === "INVALID_CREDENTIALS";
      if (wrongCredentials) attempt.failed();
      else attempt.abandoned();
      throw error;
    }
    attempt.succeeded();
    res.status(200).json(result);
  };

  router.post("/signup", validateBody(signupSchema), authController.signup);
  router.post("/login", validateBody(loginSchema), loginHandler);
  router.get("/me", authenticate, authController.me);
  return router;
}
