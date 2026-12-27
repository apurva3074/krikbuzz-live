/**
 * db:seed:matches — add placeholder upcoming and completed matches, so the
 * home page and the Match Centre have more than the one live demo match.
 *
 *   npm run db:seed:matches:dev            add them (tsx, during development)
 *   npm run db:seed:matches:dev -- --remove  delete them again
 *   (compiled: node dist/scripts/seed-dummy-matches.js [--remove])
 *
 * Every row it creates has an id starting with "dummy-" (four extra teams,
 * seven matches, three results), and --remove deletes exactly those rows
 * plus anything users attached to the dummy matches (predictions, chat).
 * Adding is idempotent: rows that already exist are left as they are, so
 * re-run with --remove first to move the dates relative to today again.
 * Never touches the demo match, its teams, scores or ball history. All
 * names are fictional.
 *
 * Targets DATABASE_URL from the same validated configuration as the server
 * (real environment variables, falling back to server/.env). It prints the
 * target database name and host, never credentials.
 *
 * Exit codes: 0 done, 1 failure (nothing written).
 */
import { pathToFileURL } from "node:url";
import type { MatchFormat, ResultType } from "../generated/prisma/client.js";
import { describeDatabaseUrl } from "./promote-admin.js";

const LOG_PREFIX = "[db:seed:matches]";
const PREFIX = "dummy-";

const TEAMS = [
  { id: "dummy-team-riv", name: "Riverside Royals", shortName: "RIV" },
  { id: "dummy-team-fal", name: "Desert Falcons", shortName: "FAL" },
  { id: "dummy-team-met", name: "Metro Strikers", shortName: "MET" },
  { id: "dummy-team-tig", name: "Summit Tigers", shortName: "TIG" },
] as const;

/** The demo match's teams (always present on a migrated database). */
const COMETS = "team1";
const HAWKS = "team2";

const DAY_MS = 24 * 60 * 60 * 1000;

/** `days` from today (UTC) at hh:mm UTC. */
function dayAt(days: number, hours: number, minutes: number): Date {
  const d = new Date(Date.now() + days * DAY_MS);
  d.setUTCHours(hours, minutes, 0, 0);
  return d;
}

interface DummyMatch {
  id: string;
  team1Id: string;
  team2Id: string;
  format: MatchFormat;
  venue: string;
  startsAt: Date;
  result?: {
    resultType: ResultType;
    winnerTeamId: string | null;
    margin: number | null;
    summary: string;
    team1: [runs: number, wickets: number, legalBalls: number];
    team2: [runs: number, wickets: number, legalBalls: number];
  };
}

function dummyMatches(): DummyMatch[] {
  return [
    // Upcoming
    { id: "dummy-up-1", team1Id: "dummy-team-riv", team2Id: "dummy-team-fal", format: "T20", venue: "Riverside Park", startsAt: dayAt(1, 14, 0) },
    { id: "dummy-up-2", team1Id: "dummy-team-met", team2Id: "dummy-team-tig", format: "ODI", venue: "Metro Stadium", startsAt: dayAt(2, 9, 30) },
    { id: "dummy-up-3", team1Id: COMETS, team2Id: "dummy-team-met", format: "T20", venue: "Krikbuzz Oval", startsAt: dayAt(4, 18, 0) },
    { id: "dummy-up-4", team1Id: HAWKS, team2Id: "dummy-team-riv", format: "TEST", venue: "Highland Ground", startsAt: dayAt(9, 4, 30) },
    // Completed
    {
      id: "dummy-done-1",
      team1Id: "dummy-team-fal",
      team2Id: "dummy-team-tig",
      format: "T20",
      venue: "Sandstone Arena",
      startsAt: dayAt(-1, 14, 0),
      result: { resultType: "WON_BY_RUNS", winnerTeamId: "dummy-team-fal", margin: 14, summary: "Desert Falcons won by 14 runs", team1: [176, 6, 120], team2: [162, 9, 120] },
    },
    {
      id: "dummy-done-2",
      team1Id: "dummy-team-met",
      team2Id: COMETS,
      format: "ODI",
      venue: "Metro Stadium",
      startsAt: dayAt(-3, 9, 30),
      result: { resultType: "WON_BY_WICKETS", winnerTeamId: COMETS, margin: 6, summary: "Coastal Comets won by 6 wickets", team1: [241, 10, 291], team2: [245, 4, 276] },
    },
    {
      id: "dummy-done-3",
      team1Id: HAWKS,
      team2Id: "dummy-team-riv",
      format: "T20",
      venue: "Highland Ground",
      startsAt: dayAt(-5, 18, 0),
      result: { resultType: "TIE", winnerTeamId: null, margin: null, summary: "Match tied", team1: [150, 8, 120], team2: [150, 7, 120] },
    },
  ];
}

async function main(argv: readonly string[]): Promise<number> {
  const remove = argv.includes("--remove");
  let env: typeof import("../config/env.js").env;
  let prisma: typeof import("../lib/prisma.js").prisma;
  try {
    ({ env } = await import("../config/env.js"));
    ({ prisma } = await import("../lib/prisma.js"));
  } catch (error) {
    // EnvValidationError messages list key names only, never values.
    console.error(`${LOG_PREFIX} ${error instanceof Error ? error.message : "Configuration could not be loaded"}`);
    return 1;
  }
  try {
    const target = describeDatabaseUrl(env.DATABASE_URL);
    console.log(`${LOG_PREFIX} target database "${target.database}" on host ${target.host}`);

    if (remove) {
      const byMatch = { matchId: { startsWith: PREFIX } };
      const counts = await prisma.$transaction([
        prisma.commentary.deleteMany({ where: byMatch }),
        prisma.chatMessage.deleteMany({ where: byMatch }),
        prisma.prediction.deleteMany({ where: byMatch }),
        prisma.ball.deleteMany({ where: byMatch }),
        prisma.matchState.deleteMany({ where: byMatch }),
        prisma.matchResult.deleteMany({ where: byMatch }),
        prisma.match.deleteMany({ where: { id: { startsWith: PREFIX } } }),
        prisma.player.deleteMany({ where: { teamId: { startsWith: PREFIX } } }),
        prisma.team.deleteMany({ where: { id: { startsWith: PREFIX } } }),
      ]);
      console.log(`${LOG_PREFIX} removed ${counts[6].count} matches and ${counts[8].count} teams.`);
      return 0;
    }

    const matches = dummyMatches();
    const teamsBy = new Map<string, string>([
      [COMETS, "Coastal Comets"],
      [HAWKS, "Highland Hawks"],
      ...TEAMS.map((t) => [t.id, t.name] as [string, string]),
    ]);
    const [teams, created, results] = await prisma.$transaction([
      prisma.team.createMany({ data: [...TEAMS], skipDuplicates: true }),
      prisma.match.createMany({
        data: matches.map((m) => ({
          id: m.id,
          name: `${teamsBy.get(m.team1Id)} v ${teamsBy.get(m.team2Id)}`,
          status: m.result ? "COMPLETED" : "UPCOMING",
          venue: m.venue,
          format: m.format,
          startsAt: m.startsAt,
          team1Id: m.team1Id,
          team2Id: m.team2Id,
        })),
        skipDuplicates: true,
      }),
      prisma.matchResult.createMany({
        data: matches.flatMap((m) =>
          m.result
            ? [
                {
                  matchId: m.id,
                  loopNo: 1,
                  resultType: m.result.resultType,
                  winnerTeamId: m.result.winnerTeamId,
                  margin: m.result.margin,
                  summary: m.result.summary,
                  team1Runs: m.result.team1[0],
                  team1Wickets: m.result.team1[1],
                  team1LegalBalls: m.result.team1[2],
                  team2Runs: m.result.team2[0],
                  team2Wickets: m.result.team2[1],
                  team2LegalBalls: m.result.team2[2],
                },
              ]
            : [],
        ),
        skipDuplicates: true,
      }),
    ]);
    console.log(`${LOG_PREFIX} created ${teams.count} teams, ${created.count} matches, ${results.count} results (existing rows left as they were).`);
    return 0;
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    console.error(`${LOG_PREFIX} failed: ${error instanceof Error ? error.name : "unknown error"}${typeof code === "string" ? ` (${code})` : ""}. Nothing was written.`);
    return 1;
  } finally {
    await prisma.$disconnect().catch(() => {});
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
