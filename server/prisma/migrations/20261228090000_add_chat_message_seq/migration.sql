-- Module 07: match chat ordering.
--
-- Additive. Hand-edited: Prisma generated
--   ALTER TABLE "ChatMessage" ADD COLUMN "seq" INTEGER NOT NULL;
-- which fails on a table that already has rows. Instead:
--   1. "seq" is added as nullable;
--   2. any existing rows are numbered 1, 2, 3, ... per match, oldest first
--      (createdAt, then id), so existing messages keep their order; only the
--      new column is written, no other value of any row changes;
--   3. "seq" becomes NOT NULL;
--   4. unique ("matchId", "seq"): the final guard against duplicate numbers,
--      and the index chat history reads use;
--   5. hand-written CHECK constraints (Prisma cannot model them).
--
-- New messages get their seq from chat.repository.ts under a per-match
-- advisory lock. Ball sequencing ("Ball"."seq", "MatchState") is untouched.

-- AlterTable
ALTER TABLE "ChatMessage" ADD COLUMN "seq" INTEGER;

-- Backfill (a no-op on an empty table)
UPDATE "ChatMessage" AS c
SET "seq" = numbered."rowNumber"
FROM (
  SELECT "id", row_number() OVER (PARTITION BY "matchId" ORDER BY "createdAt", "id")::int AS "rowNumber"
  FROM "ChatMessage"
) AS numbered
WHERE c."id" = numbered."id";

ALTER TABLE "ChatMessage" ALTER COLUMN "seq" SET NOT NULL;

-- CreateIndex
CREATE UNIQUE INDEX "ChatMessage_matchId_seq_key" ON "ChatMessage"("matchId", "seq");

-- ---------------------------------------------------------------------------
-- ChatMessage CHECK constraints
-- ---------------------------------------------------------------------------

ALTER TABLE "ChatMessage"
  ADD CONSTRAINT "ChatMessage_seq_positive"
    CHECK ("seq" >= 1),
  -- The API allows 500 characters; 2000 bytes is the most 500 UTF-8
  -- characters can take, so this only bounds what any writer can store.
  ADD CONSTRAINT "ChatMessage_text_valid"
    CHECK (btrim("text") <> '' AND octet_length("text") <= 2000);
