import type { AuthUser } from "../modules/auth/auth.types.js";

declare global {
  namespace Express {
    interface Request {
      /**
       * Set by the `authenticate` middleware after the access token has been
       * verified and the user re-loaded from the database. Undefined on
       * routes that do not use `authenticate`; use `requireAuthUser(req)` in
       * protected handlers instead of reading this directly.
       */
      user?: AuthUser;
    }
  }
}

export {};
