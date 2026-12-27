/**
 * Read-only match listing for GET /api/matches (docs/api.md).
 *
 * One SQL statement for the whole list (Match LEFT JOIN MatchState, its
 * two Teams and its latest MatchResult), so the list costs one round trip however many matches exist:
 * no per-match query. Only persisted columns are read; `runRate` and the
 * batting side are derived from them.
 */
import type { MatchFormat, MatchStatus, ResultType } from "../../generated/prisma/client.js";
import { battingTeamNumber } from "../simulator/simulator.config.js";

/** One side of a match, as persisted in Team. */
export interface MatchTeamSummary {
  id: string;
  name: string;
  shortName: string;
  /** True for the side batting in the match's current innings. */
  batting: boolean;
}

/**
 * The result of the match's most recently completed loop (MatchResult with
 * the highest loopNo). For the looping demo match this is the previous
 * loop's result while the current one is live.
 */
export interface MatchResultSummary {
  loopNo: number;
  resultType: ResultType;
  /** Null exactly for a TIE. */
  winnerTeamId: string | null;
  /** Runs (WON_BY_RUNS) or wickets in hand (WON_BY_WICKETS); null for a TIE. */
  margin: number | null;
  summary: string;
  /** Each side's final innings total in that loop (team 1 batted first). */
  team1: InningsTotal;
  team2: InningsTotal;
}

/** An innings total as MatchResult stores it. */
export interface InningsTotal {
  runs: number;
  wickets: number;
  legalBalls: number;
}

/** One entry of the list. Score fields are null for a match without a MatchState row. */
export interface MatchSummary {
  id: string;
  name: string;
  status: MatchStatus;
  venue: string | null;
  format: MatchFormat;
  /** Scheduled start, ISO 8601; null when not scheduled. */
  startsAt: string | null;
  /**
   * The match's persisted sides, team 1 first then team 2 (team 1 bats in
   * odd innings, team 2 in even ones). A side the match has no Team for is
   * left out: never invented.
   */
  teams: MatchTeamSummary[];
  /** Id of the side batting in the current innings, or null (no MatchState, or that side has no team). */
  battingTeamId: string | null;
  innings: number | null;
  runs: number | null;
  wickets: number | null;
  legalBalls: number | null;
  /** Runs per six legal balls, rounded to 2 decimals; 0 before the first legal ball. */
  runRate: number | null;
  /** Seq of the latest persisted ball of the match (MatchState.lastSeq; 0 before the first). */
  lastSeq: number | null;
  /** Null until the match (or one demo loop) has completed. */
  latestResult: MatchResultSummary | null;
}

export interface MatchCatalog {
  listMatches(): Promise<MatchSummary[]>;
  matchExists(matchId: string): Promise<boolean>;
}

/** The Prisma calls the catalog makes (any client of this schema satisfies it). */
export interface MatchCatalogDatabase {
  $queryRaw<T = unknown>(query: TemplateStringsArray, ...values: unknown[]): Promise<T>;
  match: {
    findUnique(args: { where: { id: string }; select: { id: true } }): Promise<{ id: string } | null>;
  };
}

interface MatchRow {
  id: string;
  name: string;
  status: string;
  venue: string | null;
  format: string;
  startsAt: Date | null;
  team1Id: string | null;
  team1Name: string | null;
  team1ShortName: string | null;
  team2Id: string | null;
  team2Name: string | null;
  team2ShortName: string | null;
  innings: number | null;
  runs: number | null;
  wickets: number | null;
  legalBalls: number | null;
  lastSeq: number | null;
  resultLoopNo: number | null;
  resultType: string | null;
  resultWinnerTeamId: string | null;
  resultMargin: number | null;
  resultSummary: string | null;
  resultTeam1Runs: number | null;
  resultTeam1Wickets: number | null;
  resultTeam1LegalBalls: number | null;
  resultTeam2Runs: number | null;
  resultTeam2Wickets: number | null;
  resultTeam2LegalBalls: number | null;
}

/** Runs per over (six legal balls), rounded to 2 decimals; 0 before the first legal ball. */
export function runRate(runs: number, legalBalls: number): number {
  if (legalBalls <= 0) return 0;
  return Math.round(((runs * 6) / legalBalls) * 100) / 100;
}

export function toMatchSummary(row: MatchRow): MatchSummary {
  const hasState = row.lastSeq !== null;
  const batting = hasState ? battingTeamNumber(row.innings!) : null;
  const sides = [
    { number: 1, id: row.team1Id, name: row.team1Name, shortName: row.team1ShortName },
    { number: 2, id: row.team2Id, name: row.team2Name, shortName: row.team2ShortName },
  ] as const;
  const teams: MatchTeamSummary[] = [];
  for (const side of sides) {
    // A team id always has its Team row (foreign key); both checked for safety.
    if (side.id === null || side.name === null || side.shortName === null) continue;
    teams.push({ id: side.id, name: side.name, shortName: side.shortName, batting: side.number === batting });
  }
  return {
    id: row.id,
    name: row.name,
    status: row.status as MatchStatus,
    venue: row.venue,
    format: row.format as MatchFormat,
    startsAt: row.startsAt === null ? null : row.startsAt.toISOString(),
    teams,
    battingTeamId: teams.find((team) => team.batting)?.id ?? null,
    innings: hasState ? row.innings : null,
    runs: hasState ? row.runs : null,
    wickets: hasState ? row.wickets : null,
    legalBalls: hasState ? row.legalBalls : null,
    runRate: hasState ? runRate(row.runs!, row.legalBalls!) : null,
    lastSeq: row.lastSeq,
    latestResult:
      row.resultLoopNo === null
        ? null
        : {
            loopNo: row.resultLoopNo,
            resultType: row.resultType as ResultType,
            winnerTeamId: row.resultWinnerTeamId,
            margin: row.resultMargin,
            summary: row.resultSummary!,
            team1: { runs: row.resultTeam1Runs!, wickets: row.resultTeam1Wickets!, legalBalls: row.resultTeam1LegalBalls! },
            team2: { runs: row.resultTeam2Runs!, wickets: row.resultTeam2Wickets!, legalBalls: row.resultTeam2LegalBalls! },
          },
  };
}

export function createMatchCatalog(db: MatchCatalogDatabase): MatchCatalog {
  return {
    async listMatches() {
      // Oldest first, then by id: a stable order that never depends on status changes.
      const rows = await db.$queryRaw<MatchRow[]>`
        SELECT
          m."id", m."name", m."status"::text AS "status",
          m."venue", m."format"::text AS "format", m."startsAt",
          t1."id" AS "team1Id", t1."name" AS "team1Name", t1."shortName" AS "team1ShortName",
          t2."id" AS "team2Id", t2."name" AS "team2Name", t2."shortName" AS "team2ShortName",
          s."innings", s."runs", s."wickets", s."legalBalls", s."lastSeq",
          r."loopNo" AS "resultLoopNo", r."resultType"::text AS "resultType",
          r."winnerTeamId" AS "resultWinnerTeamId", r."margin" AS "resultMargin",
          r."summary" AS "resultSummary",
          r."team1Runs" AS "resultTeam1Runs", r."team1Wickets" AS "resultTeam1Wickets", r."team1LegalBalls" AS "resultTeam1LegalBalls",
          r."team2Runs" AS "resultTeam2Runs", r."team2Wickets" AS "resultTeam2Wickets", r."team2LegalBalls" AS "resultTeam2LegalBalls"
        FROM "Match" m
        LEFT JOIN "MatchState" s ON s."matchId" = m."id"
        LEFT JOIN "Team" t1 ON t1."id" = m."team1Id"
        LEFT JOIN "Team" t2 ON t2."id" = m."team2Id"
        -- Latest result only: one primary-key index lookup per match.
        LEFT JOIN LATERAL (
          SELECT "loopNo", "resultType", "winnerTeamId", "margin", "summary",
            "team1Runs", "team1Wickets", "team1LegalBalls", "team2Runs", "team2Wickets", "team2LegalBalls"
          FROM "MatchResult"
          WHERE "matchId" = m."id"
          ORDER BY "loopNo" DESC
          LIMIT 1
        ) r ON true
        ORDER BY m."createdAt" ASC, m."id" ASC`;
      return rows.map(toMatchSummary);
    },
    async matchExists(matchId) {
      return (await db.match.findUnique({ where: { id: matchId }, select: { id: true } })) !== null;
    },
  };
}
