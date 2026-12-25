import { Router } from "express";
import { authenticate } from "../../middleware/authenticate.js";
import { validateBody } from "../../middleware/validate.js";
import * as authController from "./auth.controller.js";
import { loginSchema, signupSchema } from "./auth.schemas.js";

// TODO(security): add brute-force / rate limiting to auth routes before
// deployment (deliberately deferred in Module 02).
export const authRouter = Router();

authRouter.post("/signup", validateBody(signupSchema), authController.signup);
authRouter.post("/login", validateBody(loginSchema), authController.login);
authRouter.get("/me", authenticate, authController.me);
