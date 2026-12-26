/**
 * Idempotent seed of the demo teams and players (DEMO_TEAMS).
 *
 * - Creates only what is missing, by the fixed ids ("team1", "team2",
 *   "team1-p01" ... "team2-p11"): it reads which exist, checks for conflicts,
 *   then inserts only the missing rows (one createMany per table), all in
 *   one SERIALIZABLE transaction. An existing row is never written, so
 *   running it twice creates nothing the second time. A concurrent seed
 *   makes one of the two transactions fail and roll back (re-run it).
 * - Never overwrites anything: a demo player id that already exists on
 *   another team or slot, or another player occupying a demo batting slot,
 *   is a conflict. Conflicts abort the whole seed (one transaction, nothing
 *   written) with SeedConflictError listing them.
 * - Touches only Team and Player: never Match, MatchState or Ball, so no
 *   score, sequence number or ball history can change.
 */
import { Prisma } from "../../generated/prisma/client.js";
import { DEMO_TEAMS, type DemoTeam } from "./teams.demo.js";

export interface SeedReport {
  teamsCreated: number;
  playersCreated: number;
  /** Rows that already existed and were left exactly as they were. */
  teamsUnchanged: number;
  playersUnchanged: number;
}

export class SeedConflictError extends Error {
  constructor(readonly conflicts: readonly string[]) {
    super(`Demo team seed refused (nothing written): ${conflicts.join("; ")}`);
    this.name = "SeedConflictError";
  }
}

type TeamRow = { id: string };
type PlayerRow = { id: string; teamId: string; slot: number };

/** The Prisma calls the seed makes inside its transaction. */
export interface SeedTransaction {
  team: {
    findMany(args: { where: { id: { in: string[] } }; select: { id: true } }): Promise<TeamRow[]>;
    createMany(args: { data: { id: string; name: string; shortName: string }[] }): Promise<{ count: number }>;
  };
  player: {
    findMany(args: {
      where: { OR: ({ id: { in: string[] } } | { teamId: { in: string[] } })[] };
      select: { id: true; teamId: true; slot: true };
    }): Promise<PlayerRow[]>;
    createMany(args: { data: { id: string; name: string; teamId: string; slot: number }[] }): Promise<{ count: number }>;
  };
}

export interface SeedDatabase {
  $transaction<R>(
    fn: (tx: SeedTransaction) => Promise<R>,
    options: { isolationLevel: Prisma.TransactionIsolationLevel; maxWait: number; timeout: number },
  ): Promise<R>;
}

/** A handful of statements, but each is a network round trip: generous, never unlimited. */
const SEED_TRANSACTION = { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, maxWait: 10_000, timeout: 30_000 } as const;

/** The conflicts that would make seeding `teams` overwrite or collide with existing players. */
export function findConflicts(teams: readonly DemoTeam[], existing: readonly PlayerRow[]): string[] {
  const conflicts: string[] = [];
  const byId = new Map(existing.map((p) => [p.id, p]));
  const bySlot = new Map(existing.map((p) => [`${p.teamId}#${p.slot}`, p]));
  for (const team of teams) {
    for (const player of team.players) {
      const found = byId.get(player.id);
      if (found && (found.teamId !== team.id || found.slot !== player.slot)) {
        conflicts.push(`player ${player.id} exists on team ${found.teamId} slot ${found.slot}, expected ${team.id} slot ${player.slot}`);
      }
      const occupant = bySlot.get(`${team.id}#${player.slot}`);
      if (!found && occupant && occupant.id !== player.id) {
        conflicts.push(`slot ${player.slot} of team ${team.id} is taken by player ${occupant.id}`);
      }
    }
  }
  return conflicts;
}

export async function seedDemoTeams(db: SeedDatabase, teams: readonly DemoTeam[] = DEMO_TEAMS): Promise<SeedReport> {
  const teamIds = teams.map((t) => t.id);
  const playerIds = teams.flatMap((t) => t.players.map((p) => p.id));
  // SERIALIZABLE: two concurrent seeds cannot both pass the conflict check and then collide.
  return db.$transaction(
    async (tx) => {
      const existingTeams = new Set((await tx.team.findMany({ where: { id: { in: teamIds } }, select: { id: true } })).map((t) => t.id));
      const existingPlayers = await tx.player.findMany({
        where: { OR: [{ id: { in: playerIds } }, { teamId: { in: teamIds } }] },
        select: { id: true, teamId: true, slot: true },
      });
      const conflicts = findConflicts(teams, existingPlayers);
      if (conflicts.length > 0) throw new SeedConflictError(conflicts);

      const knownPlayers = new Set(existingPlayers.map((p) => p.id));
      const missingTeams = teams.filter((t) => !existingTeams.has(t.id));
      const missingPlayers = teams.flatMap((t) =>
        t.players.filter((p) => !knownPlayers.has(p.id)).map((p) => ({ id: p.id, name: p.name, teamId: t.id, slot: p.slot })),
      );
      // Teams first: players reference them.
      if (missingTeams.length > 0) {
        await tx.team.createMany({ data: missingTeams.map((t) => ({ id: t.id, name: t.name, shortName: t.shortName })) });
      }
      if (missingPlayers.length > 0) await tx.player.createMany({ data: missingPlayers });
      const report: SeedReport = {
        teamsCreated: missingTeams.length,
        playersCreated: missingPlayers.length,
        teamsUnchanged: teams.length - missingTeams.length,
        playersUnchanged: playerIds.length - missingPlayers.length,
      };
      return report;
    },
    SEED_TRANSACTION,
  );
}
