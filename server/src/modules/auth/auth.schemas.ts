import { z } from "zod";

export const NAME_MAX_LENGTH = 100;
export const EMAIL_MAX_LENGTH = 254;
export const PASSWORD_MIN_LENGTH = 8;
/** bcrypt ignores input beyond 72 bytes, so longer passwords are rejected. */
export const PASSWORD_MAX_BYTES = 72;

const nameField = z
  .string({ error: "Name is required" })
  .trim()
  .min(1, { error: "Name is required" })
  .max(NAME_MAX_LENGTH, { error: `Name must be at most ${NAME_MAX_LENGTH} characters` });

/**
 * Trimmed and lower-cased BEFORE the format check, so " A@B.com " is stored
 * as "a@b.com" and case variants cannot create duplicate accounts.
 * Exported so other entry points (e.g. the admin:promote CLI) normalise
 * emails exactly like signup and login.
 */
export const emailField = z
  .string({ error: "Email is required" })
  .trim()
  .toLowerCase()
  .max(EMAIL_MAX_LENGTH, { error: `Email must be at most ${EMAIL_MAX_LENGTH} characters` })
  .pipe(z.email({ error: "Email must be a valid email address" }));

/**
 * Not trimmed: whitespace is a legitimate part of a password. Length is
 * counted in Unicode code points ("characters"), the upper bound in UTF-8
 * bytes (bcrypt's limit). No composition rules, by design.
 */
const passwordField = z
  .string({ error: "Password is required" })
  .refine((value) => [...value].length >= PASSWORD_MIN_LENGTH, {
    error: `Password must be at least ${PASSWORD_MIN_LENGTH} characters`,
  })
  .refine((value) => Buffer.byteLength(value, "utf8") <= PASSWORD_MAX_BYTES, {
    error: `Password must be at most ${PASSWORD_MAX_BYTES} bytes when UTF-8 encoded`,
  });

/**
 * POST /api/auth/signup body. z.object() strips unknown keys, so a
 * client-supplied `role` (or any other field) never reaches the service.
 */
export const signupSchema = z.object({
  name: nameField,
  email: emailField,
  password: passwordField,
});

export type SignupInput = z.infer<typeof signupSchema>;

/**
 * POST /api/auth/login body. Same email normalisation as signup so lookups
 * match stored addresses. The password is not trimmed and has no strength
 * rules (it only needs to match); the 72-byte cap mirrors signup, since no
 * longer password can exist.
 */
export const loginSchema = z.object({
  email: emailField,
  password: z
    .string({ error: "Password is required" })
    .min(1, { error: "Password is required" })
    .refine((value) => Buffer.byteLength(value, "utf8") <= PASSWORD_MAX_BYTES, {
      error: `Password must be at most ${PASSWORD_MAX_BYTES} bytes when UTF-8 encoded`,
    }),
});

export type LoginInput = z.infer<typeof loginSchema>;
