-- Module 04.3.2: persistent simulator state.
--
-- Additive only (both databases had zero "Ball" rows when this was written,
-- so the new NOT NULL columns need no backfill):
--   1. "Ball" gains every field needed to rebuild the scoring engine's
--      DeliveryInput losslessly, plus the scoring state after the delivery.
--   2. New one-to-one "MatchState" table holding the live InningsState and
--      its InningsConfig.
--   3. Hand-written CHECK constraints and two triggers (Prisma cannot model
--      them, and its drift detection ignores them).

-- AlterTable
ALTER TABLE "Ball" ADD COLUMN     "bowlerId" TEXT NOT NULL,
ADD COLUMN     "byeRuns" INTEGER NOT NULL,
ADD COLUMN     "legByeRuns" INTEGER NOT NULL,
ADD COLUMN     "legalBallsAfter" INTEGER NOT NULL,
ADD COLUMN     "nextBatterId" TEXT,
ADD COLUMN     "noBallPenalty" INTEGER NOT NULL,
ADD COLUMN     "nonStrikerId" TEXT NOT NULL,
ADD COLUMN     "playerOutId" TEXT,
ADD COLUMN     "runsAfter" INTEGER NOT NULL,
ADD COLUMN     "strikerId" TEXT NOT NULL,
ADD COLUMN     "wicketsAfter" INTEGER NOT NULL,
ADD COLUMN     "wideCompletedRuns" INTEGER NOT NULL,
ADD COLUMN     "widePenalty" INTEGER NOT NULL;

-- CreateTable
CREATE TABLE "MatchState" (
    "matchId" TEXT NOT NULL,
    "loopNo" INTEGER NOT NULL,
    "innings" INTEGER NOT NULL,
    "runs" INTEGER NOT NULL,
    "wickets" INTEGER NOT NULL,
    "legalBalls" INTEGER NOT NULL,
    "strikerId" TEXT NOT NULL,
    "nonStrikerId" TEXT NOT NULL,
    "currentBowlerId" TEXT,
    "previousBowlerId" TEXT,
    "dismissedBatterIds" TEXT[],
    "target" INTEGER,
    "isCompleted" BOOLEAN NOT NULL,
    "lastSeq" INTEGER NOT NULL,
    "maxLegalBalls" INTEGER NOT NULL,
    "maxWickets" INTEGER NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MatchState_pkey" PRIMARY KEY ("matchId")
);

-- AddForeignKey
ALTER TABLE "MatchState" ADD CONSTRAINT "MatchState_matchId_fkey" FOREIGN KEY ("matchId") REFERENCES "Match"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ---------------------------------------------------------------------------
-- MatchState CHECK constraints
-- ---------------------------------------------------------------------------

ALTER TABLE "MatchState"
  ADD CONSTRAINT "MatchState_counters_non_negative"
    CHECK ("runs" >= 0 AND "wickets" >= 0 AND "legalBalls" >= 0 AND "lastSeq" >= 0),
  ADD CONSTRAINT "MatchState_position_positive"
    CHECK ("loopNo" >= 1 AND "innings" >= 1),
  ADD CONSTRAINT "MatchState_config_positive"
    CHECK ("maxLegalBalls" > 0 AND "maxWickets" > 0),
  ADD CONSTRAINT "MatchState_wickets_within_limit"
    CHECK ("wickets" <= "maxWickets"),
  ADD CONSTRAINT "MatchState_legal_balls_within_limit"
    CHECK ("legalBalls" <= "maxLegalBalls"),
  -- Every legal ball is a delivery with its own seq.
  ADD CONSTRAINT "MatchState_last_seq_covers_legal_balls"
    CHECK ("lastSeq" >= "legalBalls"),
  -- Prisma maps String[] to a nullable TEXT[]; NOT NULL is enforced here so
  -- the column definition stays exactly as Prisma expects.
  ADD CONSTRAINT "MatchState_dismissed_matches_wickets"
    CHECK ("dismissedBatterIds" IS NOT NULL AND cardinality("dismissedBatterIds") = "wickets"),
  ADD CONSTRAINT "MatchState_distinct_batters"
    CHECK ("strikerId" <> "nonStrikerId"),
  ADD CONSTRAINT "MatchState_target_positive"
    CHECK ("target" IS NULL OR "target" > 0);

-- ---------------------------------------------------------------------------
-- Ball CHECK constraints
-- ---------------------------------------------------------------------------

ALTER TABLE "Ball"
  ADD CONSTRAINT "Ball_seq_positive"
    CHECK ("seq" >= 1),
  -- Zero-based over; ballInOver = legalBallsBeforeDelivery % 6 + 1.
  ADD CONSTRAINT "Ball_position_valid"
    CHECK ("loopNo" >= 1 AND "innings" >= 1 AND "over" >= 0 AND "ballInOver" BETWEEN 1 AND 6),
  ADD CONSTRAINT "Ball_runs_non_negative"
    CHECK (
      "batterRuns" >= 0 AND "wideCompletedRuns" >= 0 AND "byeRuns" >= 0 AND "legByeRuns" >= 0
      AND "extraRuns" >= 0 AND "totalRuns" >= 0
      AND "runsAfter" >= 0 AND "wicketsAfter" >= 0 AND "legalBallsAfter" >= 0
    ),
  ADD CONSTRAINT "Ball_penalties_binary"
    CHECK ("widePenalty" IN (0, 1) AND "noBallPenalty" IN (0, 1)),
  ADD CONSTRAINT "Ball_extra_runs_sum"
    CHECK ("extraRuns" = "widePenalty" + "wideCompletedRuns" + "noBallPenalty" + "byeRuns" + "legByeRuns"),
  ADD CONSTRAINT "Ball_total_runs_sum"
    CHECK ("totalRuns" = "batterRuns" + "extraRuns"),
  ADD CONSTRAINT "Ball_is_legal_rule"
    CHECK ("isLegal" = ("widePenalty" = 0 AND "noBallPenalty" = 0)),
  ADD CONSTRAINT "Ball_is_wicket_rule"
    CHECK ("isWicket" = ("dismissalType" IS NOT NULL)),
  -- A dismissed player exactly when there is a dismissal; an incoming
  -- batter only on a dismissal.
  ADD CONSTRAINT "Ball_player_out_rule"
    CHECK (
      ("dismissalType" IS NULL) = ("playerOutId" IS NULL)
      AND ("nextBatterId" IS NULL OR "dismissalType" IS NOT NULL)
    );

-- ---------------------------------------------------------------------------
-- Trigger: MatchState."lastSeq" may stay the same or grow by exactly one.
-- ---------------------------------------------------------------------------

CREATE FUNCTION "match_state_last_seq_step"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."lastSeq" <> OLD."lastSeq" AND NEW."lastSeq" <> OLD."lastSeq" + 1 THEN
    RAISE EXCEPTION 'MatchState.lastSeq may only stay the same or increase by one (was %, got %)',
      OLD."lastSeq", NEW."lastSeq"
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "MatchState_lastSeq_step"
  BEFORE UPDATE ON "MatchState"
  FOR EACH ROW EXECUTE FUNCTION "match_state_last_seq_step"();

-- ---------------------------------------------------------------------------
-- Trigger: "Ball" rows are append-only. Row-level UPDATE and DELETE are
-- rejected (TRUNCATE, used only by the guarded test reset, is not a row
-- operation and is unaffected).
-- ---------------------------------------------------------------------------

CREATE FUNCTION "ball_reject_update_delete"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Ball rows are append-only: % is not allowed', TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$;

CREATE TRIGGER "Ball_append_only"
  BEFORE UPDATE OR DELETE ON "Ball"
  FOR EACH ROW EXECUTE FUNCTION "ball_reject_update_delete"();
