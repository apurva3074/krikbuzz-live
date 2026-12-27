import type { InningsConfig } from "../scoring/scoring.types.js";
import type { InningsRoster, OutcomeWeights } from "./simulator.types.js";

/**
 * The innings limits of the demo match (T20: 20 overs, 10 wickets). Every
 * persisted MatchState must carry exactly this config; recovery checks it.
 * 10 wickets is the most the 11-player demo roster allows.
 */
export const DEMO_INNINGS_CONFIG: Readonly<InningsConfig> = Object.freeze({
  maxLegalBalls: 120,
  maxWickets: 10,
});

/** Id of the single continuously simulated demo match. */
export const DEMO_MATCH_ID = "demo";
/** Display name used when the demo match is first created. */
export const DEMO_MATCH_NAME = "Krikbuzz Live Demo Match";

/** Venue of the demo match (fictional ground). */
export const DEMO_MATCH_VENUE = "Krikbuzz Oval";

/**
 * Default top-level outcome weights, per 1000 deliveries, loosely modelled
 * on T20 cricket: about 33% dots, 10% fours, 4.5% sixes, 6% legal-ball
 * wickets and 4.7% wides or no-balls. How each outcome splits further (run
 * counts, wicket types, wickets off wides and no-balls) is fixed in
 * simulator.generator.ts.
 */
export const DEFAULT_OUTCOME_WEIGHTS: Readonly<OutcomeWeights> = Object.freeze({
  dot: 330,
  single: 320,
  double: 70,
  triple: 6,
  four: 100,
  six: 45,
  bye: 8,
  legBye: 16,
  wide: 35,
  noBall: 12,
  wicket: 58,
});

export const DEMO_TEAM_SIZE = 11;
/** Squad slots of the bowling side who bowl (the last five). */
const DEMO_BOWLER_SLOTS = [7, 8, 9, 10, 11];

/**
 * Ids of the demo match's Team rows. Team and player names live only in the
 * database (seeded by migration 20261226090000_add_teams_and_players).
 */
export const DEMO_TEAM_IDS = Object.freeze({ team1Id: "team1", team2Id: "team2" });

/**
 * Deterministic demo player id, e.g. `team1-p01` for team 1's first player:
 * the Player row's id, written as is into Ball and MatchState.
 */
export function demoPlayerId(team: 1 | 2, slot: number): string {
  return `team${team}-p${String(slot).padStart(2, "0")}`;
}

/** Which side bats in an innings: team 1 in odd innings, team 2 in even ones. */
export function battingTeamNumber(innings: number): 1 | 2 {
  return innings % 2 === 1 ? 1 : 2;
}

/**
 * The demo roster for an innings: team 1 bats in odd innings and team 2 in
 * even ones; the other side's slots 7-11 bowl.
 */
export function createDemoRoster(innings: number): InningsRoster {
  const battingTeam = battingTeamNumber(innings);
  const bowlingTeam = battingTeam === 1 ? 2 : 1;
  return {
    battingOrder: Array.from({ length: DEMO_TEAM_SIZE }, (_, i) => demoPlayerId(battingTeam, i + 1)),
    bowlers: DEMO_BOWLER_SLOTS.map((slot) => demoPlayerId(bowlingTeam, slot)),
  };
}
