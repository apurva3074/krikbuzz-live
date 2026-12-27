-- Predictions: settlement state.
--
-- Additive only:
--   1. New enum "PredictionStatus" (PENDING, SETTLED, VOID).
--   2. "Prediction" gains "status" (NOT NULL, default PENDING), and the
--      nullable "actualRuns" and "settledAt". Existing rows (if any) become
--      PENDING with their existing default points of 0, which satisfies
--      every constraint below.
--   3. Index ("matchId", "userId") for the per-match leaderboard aggregation.
--   4. Hand-written CHECK constraints (Prisma cannot model them).
--
-- The unique key ("userId", "matchId", "loopNo", "innings", "over"), the
-- foreign keys and the other indexes already exist (init migration).

-- CreateEnum
CREATE TYPE "PredictionStatus" AS ENUM ('PENDING', 'SETTLED', 'VOID');

-- AlterTable
ALTER TABLE "Prediction" ADD COLUMN     "actualRuns" INTEGER,
ADD COLUMN     "settledAt" TIMESTAMP(3),
ADD COLUMN     "status" "PredictionStatus" NOT NULL DEFAULT 'PENDING';

-- CreateIndex
CREATE INDEX "Prediction_matchId_userId_idx" ON "Prediction"("matchId", "userId");

-- ---------------------------------------------------------------------------
-- Prediction CHECK constraints
-- ---------------------------------------------------------------------------

ALTER TABLE "Prediction"
  -- Same position rules as "Ball" (zero-based over); the simulator plays
  -- innings 1 and 2 of each loop.
  ADD CONSTRAINT "Prediction_position_valid"
    CHECK ("loopNo" >= 1 AND "innings" IN (1, 2) AND "over" >= 0),
  ADD CONSTRAINT "Prediction_points_valid"
    CHECK ("points" IN (0, 3, 10)),
  -- PENDING: nothing settled yet. SETTLED: the over's runs and a time.
  -- VOID: the over was never bowled; no runs, no points.
  ADD CONSTRAINT "Prediction_settlement_consistent"
    CHECK (
      ("status" = 'PENDING' AND "points" = 0 AND "actualRuns" IS NULL AND "settledAt" IS NULL)
      OR ("status" = 'SETTLED' AND "actualRuns" IS NOT NULL AND "actualRuns" >= 0 AND "settledAt" IS NOT NULL)
      OR ("status" = 'VOID' AND "points" = 0 AND "actualRuns" IS NULL AND "settledAt" IS NOT NULL)
    );
