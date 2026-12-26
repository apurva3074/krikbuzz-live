import { DEMO_INNINGS_CONFIG } from "../../src/modules/simulator/simulator.config.js";
import { toBallCreateData, toMatchStateCreateData } from "../../src/modules/simulator/simulator.mappers.js";
import { prisma } from "./db.js";
import type { SimulatedMatch } from "./simulated-match.js";

/**
 * Creates a match that already has `count` balls of history, in one
 * transaction of a few statements, for tests that need more balls than
 * persisting them one by one allows.
 *
 * Everything is inserted, never updated: the Match, its Ball rows and its
 * MatchState at the state after ball `count`. Rows are built with the same
 * mappers persistDelivery uses, so they read back identically. Inserting
 * respects every constraint (the lastSeq step trigger applies to updates,
 * i.e. to persisting the next ball). No notifications are sent: subscribe
 * after seeding, and continue live with persistDelivery from
 * expectedLastSeq = count.
 */
export async function seedHistory(match: SimulatedMatch, count: number): Promise<void> {
  const matchId = match.deliveries[0]!.matchId;
  const rows = match.deliveries.slice(0, count).map(toBallCreateData);
  const batches = [];
  for (let i = 0; i < rows.length; i += 500) batches.push(prisma.ball.createMany({ data: rows.slice(i, i + 500) }));
  await prisma.$transaction([
    prisma.match.create({ data: { id: matchId, name: "Replay IT" } }),
    ...batches,
    prisma.matchState.create({ data: toMatchStateCreateData(count < match.deliveries.length ? match.before[count]! : match.current, DEMO_INNINGS_CONFIG) }),
  ]);
}
