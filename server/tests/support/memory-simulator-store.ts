import type { Delivery, InningsState } from "../../src/modules/scoring/scoring.types.js";
import { DEMO_INNINGS_CONFIG } from "../../src/modules/simulator/simulator.config.js";
import { SimulatorRepositoryError } from "../../src/modules/simulator/simulator.errors.js";
import { openingInningsState } from "../../src/modules/simulator/simulator.innings.js";
import { toBallCreateData, toMatchStateUpdateData } from "../../src/modules/simulator/simulator.mappers.js";
import type { SimulatorStore } from "../../src/modules/simulator/simulator.orchestrator.js";
import {
  type PersistDeliveryParams,
  RECOVERY_PAGE_SIZE,
  type RecoveryHistoryVisitor,
} from "../../src/modules/simulator/simulator.repository.js";

/**
 * In-memory stand-in for the simulator repository with the same contract:
 * compare-and-update on lastSeq (STALE_STATE / MATCH_STATE_NOT_FOUND),
 * DUPLICATE_SEQUENCE, MATCH_ALREADY_EXISTS, Ball history without state
 * (MATCH_STATE_NOT_FOUND on snapshot) and the real mappers' write checks.
 * Data is copied in and out, like a database.
 */
export class MemorySimulatorStore implements SimulatorStore {
  matchExists = false;
  status: "UPCOMING" | "LIVE" | "COMPLETED" = "UPCOMING";
  /** The match's team ids (null = none), like Match.team1Id / team2Id. */
  teams: { team1Id: string | null; team2Id: string | null } = { team1Id: null, team2Id: null };
  /** Team ids that exist (like Team rows); others fail with TEAMS_NOT_FOUND. */
  knownTeams = new Set(["team1", "team2"]);
  state: InningsState | null = null;
  balls: Delivery[] = [];
  readonly calls = { snapshot: 0, create: 0, persist: 0, persistSucceeded: 0, status: 0, assignTeams: 0 };
  /** Runs before teams are assigned; may delay or throw. */
  beforeAssignTeams: (() => Promise<void> | void) | null = null;
  /** Runs before each persist; may delay, throw, or change the store. */
  beforePersist: ((params: PersistDeliveryParams) => Promise<void> | void) | null = null;
  /** Runs after a persist was applied, before it returns; may throw (ambiguous commit). */
  afterPersist: ((params: PersistDeliveryParams) => Promise<void> | void) | null = null;
  beforeSnapshot: (() => Promise<void> | void) | null = null;
  /** Balls per page of readRecoveryHistory (the repository's page size by default). */
  recoveryPageSize = RECOVERY_PAGE_SIZE;
  /** Pages handed to recovery visitors, by size, in order. */
  readonly recoveryPages: number[] = [];
  /** Runs after each recovery page was handed over (e.g. to lose leadership mid-read). */
  afterRecoveryPage: ((pageIndex: number) => void) | null = null;
  /** Runs before a match is created; may delay or throw. */
  beforeCreate: (() => Promise<void> | void) | null = null;

  /** Seeds the store with a history and its state, as if previously persisted. */
  seed(state: InningsState, deliveries: readonly Delivery[]): this {
    this.matchExists = true;
    this.state = structuredClone(state);
    this.balls = structuredClone([...deliveries]);
    return this;
  }

  /** The repository's recovery read: the state, then every ball in pages (not filtered by lastSeq), from one snapshot. */
  async readRecoveryHistory(matchId: string, visitor: RecoveryHistoryVisitor): Promise<"read" | null> {
    this.calls.snapshot += 1;
    await this.beforeSnapshot?.();
    // One consistent view: copied before any page is handed over.
    const balls = structuredClone(this.balls.filter((b) => b.matchId === matchId).sort((a, b) => a.seq - b.seq));
    const state = structuredClone(this.state);
    if (state === null) {
      if (balls.length === 0) return null;
      throw new SimulatorRepositoryError("MATCH_STATE_NOT_FOUND", `Match ${matchId} has ${balls.length} Ball rows but no MatchState`);
    }
    visitor.start({ state, config: { ...DEMO_INNINGS_CONFIG } });
    for (let i = 0, index = 0; i < balls.length; i += this.recoveryPageSize, index += 1) {
      const page = balls.slice(i, i + this.recoveryPageSize);
      this.recoveryPages.push(page.length);
      const more = visitor.page(page);
      this.afterRecoveryPage?.(index);
      if (!more) break;
    }
    return "read";
  }

  async createMatchWithState(params: { matchId: string; name: string; teams?: { team1Id: string; team2Id: string } }): Promise<InningsState> {
    this.calls.create += 1;
    await this.beforeCreate?.();
    if (this.matchExists) throw new SimulatorRepositoryError("MATCH_ALREADY_EXISTS", `Match ${params.matchId} already exists`);
    if (params.teams && !(this.knownTeams.has(params.teams.team1Id) && this.knownTeams.has(params.teams.team2Id))) {
      throw new SimulatorRepositoryError("TEAMS_NOT_FOUND", `The teams of match ${params.matchId} do not exist`);
    }
    const opening = openingInningsState({ matchId: params.matchId, loopNo: 1, innings: 1, lastSeq: 0, target: null });
    this.matchExists = true;
    this.teams = { team1Id: params.teams?.team1Id ?? null, team2Id: params.teams?.team2Id ?? null };
    this.state = structuredClone(opening);
    return opening;
  }

  /** The repository's conditional assignment: only when both team ids are null. */
  async assignMatchTeams(matchId: string, teams: { team1Id: string; team2Id: string }): Promise<"assigned" | "unchanged"> {
    this.calls.assignTeams += 1;
    await this.beforeAssignTeams?.();
    if (!this.matchExists || this.teams.team1Id !== null || this.teams.team2Id !== null) return "unchanged";
    if (!(this.knownTeams.has(teams.team1Id) && this.knownTeams.has(teams.team2Id))) {
      throw new SimulatorRepositoryError("TEAMS_NOT_FOUND", `The teams for match ${matchId} do not exist`);
    }
    this.teams = { ...teams };
    return "assigned";
  }

  async updateMatchStatus(matchId: string, status: "UPCOMING" | "LIVE" | "COMPLETED"): Promise<void> {
    this.calls.status += 1;
    if (!this.matchExists) throw new SimulatorRepositoryError("MATCH_NOT_FOUND", `Match ${matchId} does not exist`);
    this.status = status;
  }

  async persistDelivery(params: PersistDeliveryParams): Promise<{ lastSeq: number }> {
    this.calls.persist += 1;
    await this.beforePersist?.(params);
    this.apply(params);
    await this.afterPersist?.(params);
    this.calls.persistSucceeded += 1;
    return { lastSeq: params.delivery.seq };
  }

  /** The repository's checks and atomic write, without hooks (also used by test "other writers"). */
  apply({ matchId, expectedLastSeq, delivery, nextState }: PersistDeliveryParams): void {
    if (delivery.seq !== expectedLastSeq + 1 || nextState.lastSeq !== delivery.seq) {
      throw new SimulatorRepositoryError("INVALID_PERSIST_REQUEST", "inconsistent persist request");
    }
    toMatchStateUpdateData(nextState, DEMO_INNINGS_CONFIG);
    toBallCreateData(delivery);
    if (this.state === null) throw new SimulatorRepositoryError("MATCH_STATE_NOT_FOUND", `Match ${matchId} has no MatchState`);
    if (this.state.lastSeq !== expectedLastSeq) {
      throw new SimulatorRepositoryError("STALE_STATE", "stale", { actualLastSeq: this.state.lastSeq });
    }
    if (this.balls.some((b) => b.seq === delivery.seq)) {
      throw new SimulatorRepositoryError("DUPLICATE_SEQUENCE", `Ball ${matchId}#${delivery.seq} already exists`);
    }
    this.state = structuredClone(nextState);
    this.balls.push(structuredClone(delivery));
  }
}
