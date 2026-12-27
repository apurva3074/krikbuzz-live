/**
 * Prediction settlement, run INSIDE the transaction that persists a ball
 * (simulator.repository.ts persistDelivery), after the Ball insert and while
 * that transaction holds the MatchState row lock. So the ball and its
 * settlement commit or roll back together, and no prediction can be inserted
 * between them (submission takes the same lock: predictions.repository.ts).
 *
 * - The ball ends its over (the over's sixth legal ball) or its innings: the
 *   over's PENDING predictions are SETTLED with the runs actually scored in
 *   it (every delivery of that loop, innings and over, extras included;
 *   fewer than six legal balls when the innings ended mid-over).
 * - The ball ends its innings: every PENDING prediction for a later over of
 *   that innings and loop is VOID (the over is never bowled).
 * - Otherwise nothing is read or written.
 *
 * Every statement goes through the tagged-template $queryRaw, so all values
 * are bind parameters.
 */
import type { PredictionBucket } from "../../generated/prisma/enums.js";
import { pointsByDbBucket } from "./predictions.scoring.js";

export interface SettlementClient {
  $queryRaw<T = unknown>(query: TemplateStringsArray, ...values: unknown[]): Promise<T>;
}

/** The persisted ball, as written (toBallCreateData's fields). */
export interface SettlementBall {
  matchId: string;
  loopNo: number;
  innings: number;
  over: number;
  isLegal: boolean;
  legalBallsAfter: number;
}

export interface SettlementResult {
  /** The over whose predictions were settled, or null when the ball ended nothing. */
  settledOver: { loopNo: number; innings: number; over: number; runs: number } | null;
  settled: number;
  voided: number;
}

export const NOTHING_SETTLED: Readonly<SettlementResult> = Object.freeze({ settledOver: null, settled: 0, voided: 0 });

/** Whether this ball is the last one of its over (its sixth legal ball). */
export function endsOver(ball: Pick<SettlementBall, "isLegal" | "legalBallsAfter">): boolean {
  return ball.isLegal && ball.legalBallsAfter > 0 && ball.legalBallsAfter % 6 === 0;
}

export async function settlePredictionsForBall(
  tx: SettlementClient,
  ball: SettlementBall,
  inningsEnded: boolean,
): Promise<SettlementResult> {
  if (!inningsEnded && !endsOver(ball)) return NOTHING_SETTLED;
  const { matchId, loopNo, innings, over } = ball;

  const [{ runs }] = await tx.$queryRaw<[{ runs: number }]>`
    SELECT COALESCE(SUM(b."totalRuns"), 0)::int AS "runs"
    FROM "Ball" b
    WHERE b."matchId" = ${matchId} AND b."loopNo" = ${loopNo} AND b."innings" = ${innings} AND b."over" = ${over}`;
  const points: Record<PredictionBucket, number> = pointsByDbBucket(runs);

  const settledRows = await tx.$queryRaw<{ id: string }[]>`
    UPDATE "Prediction" p
    SET "status" = 'SETTLED',
        "actualRuns" = ${runs},
        "points" = CASE p."bucket"
          WHEN 'RUNS_0_5' THEN ${points.RUNS_0_5}::int
          WHEN 'RUNS_6_10' THEN ${points.RUNS_6_10}::int
          ELSE ${points.RUNS_11_PLUS}::int
        END,
        "settledAt" = (now() AT TIME ZONE 'UTC')
    WHERE p."matchId" = ${matchId} AND p."loopNo" = ${loopNo} AND p."innings" = ${innings} AND p."over" = ${over}
      AND p."status" = 'PENDING'
    RETURNING p."id"`;

  let voided = 0;
  if (inningsEnded) {
    const voidedRows = await tx.$queryRaw<{ id: string }[]>`
      UPDATE "Prediction" p
      SET "status" = 'VOID', "settledAt" = (now() AT TIME ZONE 'UTC')
      WHERE p."matchId" = ${matchId} AND p."loopNo" = ${loopNo} AND p."innings" = ${innings} AND p."over" > ${over}
        AND p."status" = 'PENDING'
      RETURNING p."id"`;
    voided = voidedRows.length;
  }

  return { settledOver: { loopNo, innings, over, runs }, settled: settledRows.length, voided };
}
