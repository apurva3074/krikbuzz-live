/**
 * Player names for ball events, without one query per ball.
 *
 * ensure(deliveries) looks up, in ONE query, only the player ids of those
 * deliveries that are not cached yet; nameOf() is then a synchronous cache
 * read used while serializing. Found names are cached for the life of the
 * process (players are seed data; there is no rename API). Ids without a
 * Player row are cached as unknown for `missTtlMs`, so a row seeded later is
 * picked up without a query per ball meanwhile.
 *
 * Names are display-only: a failed lookup is logged and leaves the names
 * unknown (null in the event) instead of failing or delaying delivery; the
 * next ensure() tries again. The cache is bounded (`maxEntries`).
 */
import type { Delivery } from "../scoring/scoring.types.js";
import type { PlayerNames } from "../realtime/realtime.messages.js";

export interface PlayerDirectory extends PlayerNames {
  /** Makes nameOf() answer for every player of `deliveries` (one query at most). Never throws. */
  ensure(deliveries: readonly Delivery[]): Promise<void>;
}

/** No names, no queries (e.g. a feed manager created without a directory). */
export const NO_PLAYER_DIRECTORY: PlayerDirectory = Object.freeze({
  nameOf: () => null,
  ensure: async () => {},
});

export interface PlayerDirectoryDatabase {
  player: {
    findMany(args: { where: { id: { in: string[] } }; select: { id: true; name: true } }): Promise<{ id: string; name: string }[]>;
  };
}

export interface PlayerDirectoryOptions {
  /** How long an id without a Player row stays cached as unknown (default 60 s). */
  missTtlMs?: number;
  /** Cache size bound; beyond it the cache is cleared and refilled (default 10 000). */
  maxEntries?: number;
  now?: () => number;
  log?: (message: string) => void;
}

/** The player ids a delivery names: striker, non-striker, bowler and, on a wicket, the dismissed player. */
export function playerIdsOf(delivery: Delivery): string[] {
  const ids = [delivery.strikerId, delivery.nonStrikerId, delivery.bowlerId];
  if (delivery.playerOutId !== null) ids.push(delivery.playerOutId);
  return ids;
}

export function createPlayerDirectory(db: PlayerDirectoryDatabase, options: PlayerDirectoryOptions = {}): PlayerDirectory {
  const missTtlMs = options.missTtlMs ?? 60_000;
  const maxEntries = options.maxEntries ?? 10_000;
  const now = options.now ?? Date.now;
  const log = options.log ?? ((message: string) => console.error(`[players] ${message}`));
  /** Known names; null = no Player row, as of `missedAt`. */
  const names = new Map<string, string | null>();
  const missedAt = new Map<string, number>();

  const isCached = (id: string, at: number): boolean => {
    if (!names.has(id)) return false;
    if (names.get(id) !== null) return true;
    return at - (missedAt.get(id) ?? 0) < missTtlMs;
  };

  return {
    nameOf(id) {
      return names.get(id) ?? null;
    },

    async ensure(deliveries) {
      const at = now();
      const wanted = new Set<string>();
      for (const delivery of deliveries) for (const id of playerIdsOf(delivery)) if (!isCached(id, at)) wanted.add(id);
      if (wanted.size === 0) return;
      let rows: { id: string; name: string }[];
      try {
        rows = await db.player.findMany({ where: { id: { in: [...wanted] } }, select: { id: true, name: true } });
      } catch (error) {
        // Error class and code only: Prisma messages can carry query details.
        const code = (error as { code?: unknown }).code;
        log(`player name lookup failed (${error instanceof Error ? error.name : "unknown error"}${typeof code === "string" ? ` ${code}` : ""}); names stay unknown for now`);
        return;
      }
      if (names.size + wanted.size > maxEntries) {
        names.clear();
        missedAt.clear();
      }
      const found = new Map(rows.map((row) => [row.id, row.name]));
      for (const id of wanted) {
        const name = found.get(id);
        if (name === undefined) {
          names.set(id, null);
          missedAt.set(id, at);
        } else {
          names.set(id, name);
          missedAt.delete(id);
        }
      }
    },
  };
}
