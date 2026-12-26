import { AppError } from "../../errors/AppError.js";
import { unauthenticatedError } from "../../errors/unauthenticated.js";
import { Prisma } from "../../generated/prisma/client.js";
import { signAccessToken } from "../../lib/jwt.js";
import { hashPassword, verifyPassword } from "../../lib/password.js";
import { prisma } from "../../lib/prisma.js";
import type { LoginInput, SignupInput } from "./auth.schemas.js";
import type { AuthResponse, MeResponse, PublicUser } from "./auth.types.js";

/** Columns selected for any user returned to a client. */
const publicUserSelect = {
  id: true,
  name: true,
  email: true,
  role: true,
  createdAt: true,
} as const satisfies Prisma.UserSelect;

/**
 * Builds the client-facing user from an explicit allow-list. Extra
 * properties on the input (passwordHash, updatedAt, relations, ...) are
 * never copied.
 */
export function toPublicUser(user: PublicUser): PublicUser {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    createdAt: user.createdAt,
  };
}

/** The `{ token, user }` body shared by signup and login. */
function buildAuthResponse(user: PublicUser): AuthResponse {
  const publicUser = toPublicUser(user);
  return { token: signAccessToken(publicUser.id), user: publicUser };
}

function isUniqueConstraintViolation(error: unknown, field: string): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2002") {
    return false;
  }
  const target = error.meta?.target;
  if (Array.isArray(target)) return target.includes(field);
  if (typeof target === "string") return target.includes(field);
  return false;
}

/**
 * Registers a new FAN account.
 *
 * - The role is never written: the database default ('FAN', see the init
 *   migration) assigns it. signupSchema strips any client-supplied `role`,
 *   and the create data below has no role field, so nothing from the request
 *   can change it.
 * - Duplicate detection relies on the database's unique index on `email`
 *   rather than a check-then-insert, so two concurrent signups for the same
 *   address cannot both succeed: the loser gets P2002 → 409 EMAIL_IN_USE.
 */
export async function signup(input: SignupInput): Promise<AuthResponse> {
  const passwordHash = await hashPassword(input.password);

  let created: PublicUser;
  try {
    created = await prisma.user.create({
      data: {
        name: input.name,
        email: input.email,
        passwordHash,
      },
      select: publicUserSelect,
    });
  } catch (error) {
    if (isUniqueConstraintViolation(error, "email")) {
      throw new AppError(409, "EMAIL_IN_USE", "An account with this email already exists");
    }
    throw error;
  }

  return buildAuthResponse(created);
}

/**
 * Authenticates by email and password.
 *
 * - This is the only query in the application that reads `passwordHash`
 *   (explicitly selected; it is omitted from User results by default).
 * - Unknown email and wrong password produce the identical 401 response, and
 *   both perform one bcrypt comparison (against a dummy hash when there is
 *   no user), so neither the body nor the timing reveals whether an email
 *   is registered.
 */
export async function login(input: LoginInput): Promise<AuthResponse> {
  const user = await prisma.user.findUnique({
    where: { email: input.email },
    select: { ...publicUserSelect, passwordHash: true },
  });

  const passwordMatches = await verifyPassword(input.password, user?.passwordHash ?? null);

  if (!user || !passwordMatches) {
    throw new AppError(401, "INVALID_CREDENTIALS", "Invalid email or password");
  }

  return buildAuthResponse(user);
}

/**
 * Returns the current public profile of an authenticated user, read fresh
 * from the database (so `role` is always current). If the account was
 * deleted after the authenticate middleware ran, the request gets exactly the
 * same 401 (body and WWW-Authenticate header) as a token for a deleted user.
 * Database errors propagate unchanged (→ 500), never as 401.
 */
export async function getCurrentUser(userId: string): Promise<MeResponse> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: publicUserSelect,
  });
  if (user === null) {
    throw unauthenticatedError("invalid_token");
  }
  return { user: toPublicUser(user) };
}
