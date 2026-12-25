-- Rename User.password to User.passwordHash.
--
-- Hand-edited: Prisma generated a destructive DROP COLUMN "password" +
-- ADD COLUMN "passwordHash" TEXT NOT NULL, which would discard every stored
-- hash (and fail on a non-empty table). A column rename preserves all data,
-- the TEXT type and the NOT NULL constraint.

-- AlterTable
ALTER TABLE "User" RENAME COLUMN "password" TO "passwordHash";
