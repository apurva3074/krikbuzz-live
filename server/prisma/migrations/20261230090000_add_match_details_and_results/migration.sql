-- Phase 1: match details and results.
--
-- Additive. No existing value of any row changes except the demo match,
-- which gains a venue (it is already a T20: 120 legal balls an innings).
--   1. "Match" gains "venue" (nullable), "format" (default T20) and
--      "startsAt" (nullable: the always-live demo has no scheduled start).
--   2. New "MatchResult": one row per completed match, keyed by
--      ("matchId", "loopNo"), because every loop of the demo match is a whole
--      two-innings match with its own result. Other matches use loop 1.
--   3. Hand-written CHECK constraints (Prisma cannot model them).
--
-- Prisma generated ON DELETE SET NULL for "winnerTeamId"; that would turn a
-- win into a winnerless row the CHECK below rejects, so it is RESTRICT.

-- CreateEnum
CREATE TYPE "MatchFormat" AS ENUM ('T20', 'ODI', 'TEST');

-- CreateEnum
CREATE TYPE "ResultType" AS ENUM ('WON_BY_RUNS', 'WON_BY_WICKETS', 'TIE');

-- AlterTable
ALTER TABLE "Match" ADD COLUMN     "format" "MatchFormat" NOT NULL DEFAULT 'T20',
ADD COLUMN     "startsAt" TIMESTAMP(3),
ADD COLUMN     "venue" TEXT;

-- CreateTable
CREATE TABLE "MatchResult" (
    "matchId" TEXT NOT NULL,
    "loopNo" INTEGER NOT NULL,
    "resultType" "ResultType" NOT NULL,
    "winnerTeamId" TEXT,
    "margin" INTEGER,
    "summary" TEXT NOT NULL,
    "team1Runs" INTEGER NOT NULL,
    "team1Wickets" INTEGER NOT NULL,
    "team1LegalBalls" INTEGER NOT NULL,
    "team2Runs" INTEGER NOT NULL,
    "team2Wickets" INTEGER NOT NULL,
    "team2LegalBalls" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MatchResult_pkey" PRIMARY KEY ("matchId","loopNo")
);

-- AddForeignKey
ALTER TABLE "MatchResult" ADD CONSTRAINT "MatchResult_matchId_fkey" FOREIGN KEY ("matchId") REFERENCES "Match"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MatchResult" ADD CONSTRAINT "MatchResult_winnerTeamId_fkey" FOREIGN KEY ("winnerTeamId") REFERENCES "Team"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- CHECK constraints
-- ---------------------------------------------------------------------------

ALTER TABLE "Match"
  ADD CONSTRAINT "Match_venue_valid"
    CHECK ("venue" IS NULL OR (btrim("venue") <> '' AND char_length("venue") <= 200));

ALTER TABLE "MatchResult"
  ADD CONSTRAINT "MatchResult_loopNo_positive"
    CHECK ("loopNo" >= 1),
  -- A tie has no winner and no margin; a win has both, and a positive margin.
  ADD CONSTRAINT "MatchResult_winner_matches_type"
    CHECK (
      ("resultType" = 'TIE' AND "winnerTeamId" IS NULL AND "margin" IS NULL)
      OR ("resultType" <> 'TIE' AND "winnerTeamId" IS NOT NULL AND "margin" >= 1)
    ),
  ADD CONSTRAINT "MatchResult_summary_valid"
    CHECK (btrim("summary") <> '' AND char_length("summary") <= 200),
  ADD CONSTRAINT "MatchResult_scores_valid"
    CHECK (
      "team1Runs" >= 0 AND "team2Runs" >= 0
      AND "team1Wickets" BETWEEN 0 AND 10 AND "team2Wickets" BETWEEN 0 AND 10
      AND "team1LegalBalls" >= 0 AND "team2LegalBalls" >= 0
    );

-- ---------------------------------------------------------------------------
-- Demo match details (a no-op where the demo match does not exist yet)
-- ---------------------------------------------------------------------------

UPDATE "Match" SET "venue" = 'Krikbuzz Oval' WHERE "id" = 'demo' AND "venue" IS NULL;
