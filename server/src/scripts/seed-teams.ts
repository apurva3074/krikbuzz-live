/**
 * db:seed:teams — create the demo teams and players where they are missing.
 *
 *   npm run db:seed:teams        (compiled: node dist/scripts/seed-teams.js)
 *   npm run db:seed:teams:dev    (tsx, during development)
 *
 * Idempotent and non-destructive (see src/modules/teams/teams.seed.ts):
 * creates missing Team/Player rows by their fixed ids, never modifies an
 * existing row, never touches matches, scores or ball history, and refuses
 * (writing nothing) when an existing player conflicts. Migration
 * 20261226090000_add_teams_and_players already seeds the same rows, so on a
 * migrated database it normally creates nothing; it repairs rows that were
 * removed, and makes seeding repeatable.
 *
 * Targets DATABASE_URL from the same validated configuration as the server
 * (real environment variables, falling back to server/.env). It prints the
 * target database name and host, never credentials.
 *
 * Exit codes: 0 seeded or already complete, 1 failure or conflict.
 */
import { pathToFileURL } from "node:url";
import { describeDatabaseUrl } from "./promote-admin.js";

const LOG_PREFIX = "[db:seed:teams]";

async function main(): Promise<number> {
  let env: typeof import("../config/env.js").env;
  let prisma: typeof import("../lib/prisma.js").prisma;
  let seed: typeof import("../modules/teams/teams.seed.js");
  try {
    ({ env } = await import("../config/env.js"));
    ({ prisma } = await import("../lib/prisma.js"));
    seed = await import("../modules/teams/teams.seed.js");
  } catch (error) {
    // EnvValidationError messages list key names only, never values.
    console.error(`${LOG_PREFIX} ${error instanceof Error ? error.message : "Configuration could not be loaded"}`);
    return 1;
  }
  try {
    const target = describeDatabaseUrl(env.DATABASE_URL);
    console.log(`${LOG_PREFIX} target database "${target.database}" on host ${target.host}`);
    const report = await seed.seedDemoTeams(prisma);
    console.log(
      `${LOG_PREFIX} teams: ${report.teamsCreated} created, ${report.teamsUnchanged} already present; ` +
        `players: ${report.playersCreated} created, ${report.playersUnchanged} already present.`,
    );
    return 0;
  } catch (error) {
    if (error instanceof seed.SeedConflictError) {
      console.error(`${LOG_PREFIX} ${error.message}`);
    } else {
      const code = (error as { code?: unknown }).code;
      console.error(`${LOG_PREFIX} seeding failed: ${error instanceof Error ? error.name : "unknown error"}${typeof code === "string" ? ` (${code})` : ""}. Nothing was written.`);
    }
    return 1;
  } finally {
    await prisma.$disconnect().catch(() => {});
  }
}

const invokedDirectly = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (invokedDirectly) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    () => {
      console.error(`${LOG_PREFIX} unexpected failure. Nothing was confirmed.`);
      process.exitCode = 1;
    },
  );
}
