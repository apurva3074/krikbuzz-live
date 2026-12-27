/**
 * Loads a match's facts for Ask the Match (match.stats.ts): one query for
 * the match, its teams, its MatchState and its latest result; one for the
 * current loop's balls (bounded); one for the names of their players.
 * Read-only, on the main pool. The balls and the state come from separate
 * statements, so a ball committed in between can make the state one ball
 * ahead of the balls: the state is authoritative for the current score.
 */
import type { Ball, MatchState } from "../../generated/prisma/client.js";
import type { Delivery } from "../scoring/scoring.types.js";
import { fromBallRecord, fromMatchStateRecord } from "../simulator/simulator.mappers.js";
import { computeMatchFacts, type MatchFacts } from "./match.stats.js";

/** At most this many balls are read (a whole two-innings T20 game is far fewer). */
export const MAX_STATS_BALLS = 2_000;

export interface MatchStatsDatabase {
  $queryRaw<T = unknown>(query: TemplateStringsArray, ...values: unknown[]): Promise<T>;
  matchState: { findUnique(args: { where: { matchId: string } }): Promise<MatchState | null> };
  ball: {
    findMany(args: { where: { matchId: string; loopNo: number }; orderBy: { seq: "asc" }; take: number }): Promise<Ball[]>;
  };
  player: {
    findMany(args: { where: { id: { in: string[] } }; select: { id: true; name: true } }): Promise<{ id: string; name: string }[]>;
  };
}

export interface MatchFactsSource {
  /** The match's facts, or null when the match does not exist. */
  loadMatchFacts(matchId: string): Promise<MatchFacts | null>;
}

interface MatchRow {
  id: string;
  name: string;
  status: string;
  venue: string | null;
  format: string;
  team1Id: string | null;
  team1Name: string | null;
  team2Id: string | null;
  team2Name: string | null;
  resultLoopNo: number | null;
  resultSummary: string | null;
}

export function createMatchStatsRepository(db: MatchStatsDatabase): MatchFactsSource {
  return {
    async loadMatchFacts(matchId) {
      const rows = await db.$queryRaw<MatchRow[]>`
        SELECT m."id", m."name", m."status"::text AS "status", m."venue", m."format"::text AS "format",
          t1."id" AS "team1Id", t1."name" AS "team1Name", t2."id" AS "team2Id", t2."name" AS "team2Name",
          r."loopNo" AS "resultLoopNo", r."summary" AS "resultSummary"
        FROM "Match" m
        LEFT JOIN "Team" t1 ON t1."id" = m."team1Id"
        LEFT JOIN "Team" t2 ON t2."id" = m."team2Id"
        LEFT JOIN LATERAL (
          SELECT "loopNo", "summary" FROM "MatchResult" WHERE "matchId" = m."id" ORDER BY "loopNo" DESC LIMIT 1
        ) r ON true
        WHERE m."id" = ${matchId}`;
      const row = rows[0];
      if (row === undefined) return null;

      const record = await db.matchState.findUnique({ where: { matchId } });
      const persisted = record === null ? null : fromMatchStateRecord(record);
      let balls: Delivery[] = [];
      const names = new Map<string, string>();
      if (persisted !== null) {
        const ballRows = await db.ball.findMany({ where: { matchId, loopNo: persisted.state.loopNo }, orderBy: { seq: "asc" }, take: MAX_STATS_BALLS });
        balls = ballRows.map(fromBallRecord);
        const ids = new Set<string>([persisted.state.strikerId, persisted.state.nonStrikerId]);
        if (persisted.state.currentBowlerId !== null) ids.add(persisted.state.currentBowlerId);
        for (const ball of balls) {
          ids.add(ball.strikerId);
          ids.add(ball.nonStrikerId);
          ids.add(ball.bowlerId);
          if (ball.playerOutId !== null) ids.add(ball.playerOutId);
        }
        const players = await db.player.findMany({ where: { id: { in: [...ids] } }, select: { id: true, name: true } });
        for (const player of players) names.set(player.id, player.name);
      }

      return computeMatchFacts({
        match: {
          id: row.id,
          name: row.name,
          status: row.status,
          venue: row.venue,
          format: row.format,
          team1: row.team1Id === null || row.team1Name === null ? null : { id: row.team1Id, name: row.team1Name },
          team2: row.team2Id === null || row.team2Name === null ? null : { id: row.team2Id, name: row.team2Name },
        },
        state: persisted?.state ?? null,
        config: persisted?.config ?? null,
        balls,
        nameOf: (id) => names.get(id) ?? null,
        latestResult: row.resultLoopNo === null || row.resultSummary === null ? null : { loopNo: row.resultLoopNo, summary: row.resultSummary },
      });
    },
  };
}
