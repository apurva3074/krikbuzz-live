/**
 * Read-only match listing for GET /api/matches (docs/api.md).
 *
 * One SQL statement for the whole list (Match LEFT JOIN MatchState), so the
 * list costs one round trip however many matches exist: no per-match query.
 * Only persisted columns are read; `runRate` is derived from them.
 */
import type { MatchStatus } from "../../generated/prisma/client.js";

/** One entry of the list. Score fields are null for a match without a MatchState row. */
export interface MatchSummary {
  id: string;
  name: string;
  status: MatchStatus;
  /**
   * Always empty: this schema persists no teams (no Team table, no team
   * columns on Match). Kept so clients can rely on the field once teams
   * are persisted; it is never filled with invented data.
   */
  teams: never[];
  innings: number | null;
  runs: number | null;
  wickets: number | null;
  legalBalls: number | null;
  /** Runs per six legal balls, rounded to 2 decimals; 0 before the first legal ball. */
  runRate: number | null;
  /** Seq of the latest persisted ball of the match (MatchState.lastSeq; 0 before the first). */
  lastSeq: number | null;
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
  innings: number | null;
  runs: number | null;
  wickets: number | null;
  legalBalls: number | null;
  lastSeq: number | null;
}

/** Runs per over (six legal balls), rounded to 2 decimals; 0 before the first legal ball. */
export function runRate(runs: number, legalBalls: number): number {
  if (legalBalls <= 0) return 0;
  return Math.round(((runs * 6) / legalBalls) * 100) / 100;
}

export function toMatchSummary(row: MatchRow): MatchSummary {
  const hasState = row.lastSeq !== null;
  return {
    id: row.id,
    name: row.name,
    status: row.status as MatchStatus,
    teams: [],
    innings: hasState ? row.innings : null,
    runs: hasState ? row.runs : null,
    wickets: hasState ? row.wickets : null,
    legalBalls: hasState ? row.legalBalls : null,
    runRate: hasState ? runRate(row.runs!, row.legalBalls!) : null,
    lastSeq: row.lastSeq,
  };
}

export function createMatchCatalog(db: MatchCatalogDatabase): MatchCatalog {
  return {
    async listMatches() {
      // Oldest first, then by id: a stable order that never depends on status changes.
      const rows = await db.$queryRaw<MatchRow[]>`
        SELECT
          m."id", m."name", m."status"::text AS "status",
          s."innings", s."runs", s."wickets", s."legalBalls", s."lastSeq"
        FROM "Match" m
        LEFT JOIN "MatchState" s ON s."matchId" = m."id"
        ORDER BY m."createdAt" ASC, m."id" ASC`;
      return rows.map(toMatchSummary);
    },
    async matchExists(matchId) {
      return (await db.match.findUnique({ where: { id: matchId }, select: { id: true } })) !== null;
    },
  };
}
