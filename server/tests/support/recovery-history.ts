import type { Delivery } from "../../src/modules/scoring/scoring.types.js";
import type { PersistedState, SimulatorRepository } from "../../src/modules/simulator/simulator.repository.js";

/**
 * Collects everything readRecoveryHistory streams into one object (the
 * shape the former loadRecoverySnapshot returned), for assertions. Test-only:
 * it holds the whole history, which the recovery itself never does.
 * `pageSizes` receives the size of every page, in order.
 */
export async function collectRecoveryHistory(
  repository: Pick<SimulatorRepository, "readRecoveryHistory">,
  matchId: string,
  pageSizes: number[] = [],
): Promise<{ persisted: PersistedState; deliveries: Delivery[] } | null> {
  let persisted: PersistedState | undefined;
  const deliveries: Delivery[] = [];
  const read = await repository.readRecoveryHistory(matchId, {
    start: (p) => {
      persisted = p;
    },
    page: (page) => {
      pageSizes.push(page.length);
      deliveries.push(...page);
      return true;
    },
  });
  return read === null ? null : { persisted: persisted!, deliveries };
}
