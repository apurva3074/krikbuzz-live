import { AppError } from "../../errors/AppError.js";
import { Prisma, UserRole } from "../../generated/prisma/client.js";
import { hashPassword } from "../../lib/password.js";
import { prisma } from "../../lib/prisma.js";
import type { SignupInput } from "./auth.schemas.js";
import { issueAccessToken } from "./auth.token.js";
import type { AuthResponse, PublicUser } from "./auth.types.js";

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
 * - The role is always UserRole.FAN; nothing from the request can change it.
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
        role: UserRole.FAN,
      },
      select: publicUserSelect,
    });
  } catch (error) {
    if (isUniqueConstraintViolation(error, "email")) {
      throw new AppError(409, "EMAIL_IN_USE", "An account with this email already exists");
    }
    throw error;
  }

  const user = toPublicUser(created);
  return { token: issueAccessToken(user), user };
}
