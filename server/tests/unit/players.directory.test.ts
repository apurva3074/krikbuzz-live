import { describe, expect, it, vi } from "vitest";
import { createPlayerDirectory, NO_PLAYER_DIRECTORY, playerIdsOf } from "../../src/modules/teams/players.directory.js";
import { simulateMatch } from "../support/simulated-match.js";

const MATCH = simulateMatch({ matchId: "demo", seed: 9, deliveries: 300 });
const wicket = MATCH.deliveries.find((d) => d.wicketType !== null)!;

/** A fake Player table: every demo id has a name, except those in `missing`. */
function fakeDb(missing: ReadonlySet<string> = new Set()) {
  const findMany = vi.fn(async (args: { where: { id: { in: string[] } } }) =>
    args.where.id.in.filter((id) => !missing.has(id)).map((id) => ({ id, name: `Name of ${id}` })),
  );
  return { db: { player: { findMany } }, findMany };
}

describe("playerIdsOf", () => {
  it("lists striker, non-striker, bowler and, on a wicket, the dismissed player", () => {
    expect(playerIdsOf(wicket)).toEqual([wicket.strikerId, wicket.nonStrikerId, wicket.bowlerId, wicket.playerOutId]);
    const plain = MATCH.deliveries.find((d) => d.wicketType === null)!;
    expect(playerIdsOf(plain)).toEqual([plain.strikerId, plain.nonStrikerId, plain.bowlerId]);
  });
});

describe("createPlayerDirectory", () => {
  it("loads a whole page's players in ONE query, never one per ball", async () => {
    const { db, findMany } = fakeDb();
    const players = createPlayerDirectory(db);
    await players.ensure(MATCH.deliveries);
    expect(findMany).toHaveBeenCalledTimes(1);
    const asked = findMany.mock.calls[0]![0].where.id.in;
    expect(new Set(asked).size).toBe(asked.length); // each id once
    for (const d of MATCH.deliveries) {
      expect(players.nameOf(d.strikerId)).toBe(`Name of ${d.strikerId}`);
      expect(players.nameOf(d.bowlerId)).toBe(`Name of ${d.bowlerId}`);
    }
    expect(players.nameOf(wicket.playerOutId!)).toBe(`Name of ${wicket.playerOutId}`);
  });

  it("asks only for ids it does not know yet, and nothing once all are cached", async () => {
    const { db, findMany } = fakeDb();
    const players = createPlayerDirectory(db);
    await players.ensure(MATCH.deliveries.slice(0, 5));
    await players.ensure(MATCH.deliveries.slice(0, 5));
    expect(findMany).toHaveBeenCalledTimes(1);
    await players.ensure(MATCH.deliveries);
    const second = findMany.mock.calls[1]?.[0].where.id.in ?? [];
    const first = new Set(findMany.mock.calls[0]![0].where.id.in);
    expect(second.some((id: string) => first.has(id))).toBe(false);
  });

  it("caches an id without a Player row as unknown (null), and asks again only after the miss TTL", async () => {
    const delivery = MATCH.deliveries[0]!;
    const { db, findMany } = fakeDb(new Set([delivery.strikerId]));
    let now = 1_000;
    const players = createPlayerDirectory(db, { missTtlMs: 60_000, now: () => now });
    await players.ensure([delivery]);
    expect(players.nameOf(delivery.strikerId)).toBeNull();
    await players.ensure([delivery]);
    expect(findMany).toHaveBeenCalledTimes(1); // the miss is cached
    now += 60_000;
    await players.ensure([delivery]);
    expect(findMany).toHaveBeenCalledTimes(2);
    expect(findMany.mock.calls[1]![0].where.id.in).toEqual([delivery.strikerId]); // only the unknown id
  });

  it("never throws: a failed lookup leaves names unknown, logs without details, and is retried next time", async () => {
    const logged: string[] = [];
    const findMany = vi.fn().mockRejectedValueOnce(Object.assign(new Error("password=secret at db.example"), { code: "P1001" }));
    findMany.mockResolvedValue([{ id: wicket.strikerId, name: "Striker" }]);
    const players = createPlayerDirectory({ player: { findMany } }, { log: (m) => logged.push(m) });
    await expect(players.ensure([wicket])).resolves.toBeUndefined();
    expect(players.nameOf(wicket.strikerId)).toBeNull();
    expect(logged.join(" ")).toContain("P1001");
    expect(logged.join(" ")).not.toContain("secret");
    await players.ensure([wicket]);
    expect(players.nameOf(wicket.strikerId)).toBe("Striker");
  });

  it("stays bounded: past maxEntries the cache is cleared and refilled", async () => {
    const { db } = fakeDb();
    const players = createPlayerDirectory(db, { maxEntries: 4 });
    await players.ensure([MATCH.deliveries[0]!]);
    await players.ensure([wicket]);
    expect(players.nameOf(wicket.strikerId)).toBe(`Name of ${wicket.strikerId}`);
  });

  it("NO_PLAYER_DIRECTORY answers null and never queries", async () => {
    await NO_PLAYER_DIRECTORY.ensure(MATCH.deliveries);
    expect(NO_PLAYER_DIRECTORY.nameOf("team1-p01")).toBeNull();
  });
});
