/**
 * The demo match's two teams and their players: the canonical copy of the
 * rows that migration 20261226090000_add_teams_and_players seeds (a unit test
 * keeps the two identical). All names are fictional.
 *
 * Player ids are exactly the ids the simulator writes into Ball and
 * MatchState (demoPlayerId: "team1-p01" ... "team2-p11"), so ball history
 * never needs these rows: they only add names.
 */
import { DEMO_TEAM_IDS, DEMO_TEAM_SIZE, demoPlayerId } from "../simulator/simulator.config.js";

export interface DemoTeam {
  id: string;
  name: string;
  shortName: string;
  /** Batting-order slots 1..DEMO_TEAM_SIZE, in order. */
  players: readonly { id: string; name: string; slot: number }[];
}

const roster = (team: 1 | 2, names: readonly string[]): DemoTeam["players"] => {
  if (names.length !== DEMO_TEAM_SIZE) throw new Error(`team ${team} needs ${DEMO_TEAM_SIZE} names`);
  return Object.freeze(names.map((name, i) => Object.freeze({ id: demoPlayerId(team, i + 1), name, slot: i + 1 })));
};

export const DEMO_TEAMS: readonly DemoTeam[] = Object.freeze([
  Object.freeze({
    id: DEMO_TEAM_IDS.team1Id,
    name: "Coastal Comets",
    shortName: "COM",
    players: roster(1, [
      "Arjun Mehta",
      "Daniel Brooks",
      "Kabir Sethi",
      "Liam Carter",
      "Rahul Deshpande",
      "Oliver Grant",
      "Vikram Nair",
      "Samuel Price",
      "Imran Qureshi",
      "Ethan Walsh",
      "Nikhil Joshi",
    ]),
  }),
  Object.freeze({
    id: DEMO_TEAM_IDS.team2Id,
    name: "Highland Hawks",
    shortName: "HAW",
    players: roster(2, [
      "Aditya Rao",
      "James Fletcher",
      "Farhan Ali",
      "Noah Bennett",
      "Siddharth Iyer",
      "Lucas Hayes",
      "Karan Malhotra",
      "Thomas Reid",
      "Yusuf Khan",
      "Harry Collins",
      "Pranav Shetty",
    ]),
  }),
]);
