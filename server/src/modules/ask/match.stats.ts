/**
 * The stats service behind Ask the Match: every fact about a match that an
 * answer may use, computed from persisted data only (Match, MatchState, the
 * current loop's Ball rows, Player names and the latest MatchResult).
 *
 * computeMatchFacts is pure. Each fact has a stable key (e.g.
 * "inn1.batter.team1-p03.runs"), a human label and a value. The LLM only
 * phrases an answer from these facts; ask.service.ts then checks that every
 * number in the answer is one of these values (or in the question).
 *
 * Cricket rules used (the scoring engine's): a batter faces every delivery
 * except a wide; runs off the bat are the batter's; a bowler concedes runs
 * off the bat, wides and no-balls (not byes or leg byes) and is credited
 * every wicket except a run out; an over is six legal balls.
 */
import type { Delivery, InningsConfig, InningsState, WicketType } from "../scoring/scoring.types.js";

export type FactValue = string | number;

export interface Fact {
  key: string;
  label: string;
  value: FactValue;
}

export interface MatchFacts {
  matchId: string;
  /** MatchState.lastSeq the facts were computed at (0 before the first ball, null without a state). */
  asOfSeq: number | null;
  facts: Fact[];
}

export interface StatsTeam {
  id: string;
  name: string;
}

export interface StatsInput {
  match: {
    id: string;
    name: string;
    status: string;
    venue: string | null;
    format: string;
    team1: StatsTeam | null;
    team2: StatsTeam | null;
  };
  /** Null for a match without a MatchState. */
  state: InningsState | null;
  config: InningsConfig | null;
  /** The current loop's deliveries (state.loopNo), ascending seq. */
  balls: readonly Delivery[];
  nameOf: (playerId: string) => string | null;
  latestResult: { loopNo: number; summary: string } | null;
}

const round2 = (value: number) => Math.round(value * 100) / 100;
export const oversOf = (legalBalls: number) => `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;

const DISMISSAL_TEXT: Record<WicketType, string> = {
  bowled: "bowled",
  caught: "caught",
  lbw: "lbw",
  stumped: "stumped",
  hitWicket: "hit wicket",
  runOut: "run out",
};

interface BatterLine {
  id: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  dismissal: string | null;
}

interface BowlerLine {
  id: string;
  legalBalls: number;
  runs: number;
  wickets: number;
  wides: number;
  noBalls: number;
}

interface InningsSummary {
  innings: number;
  runs: number;
  wickets: number;
  legalBalls: number;
  extras: { wides: number; noBalls: number; byes: number; legByes: number; total: number };
  fours: number;
  sixes: number;
  dotBalls: number;
  batters: BatterLine[];
  bowlers: BowlerLine[];
  fallOfWickets: string[];
  partnership: { runs: number; balls: number };
  overRuns: Map<number, number>;
}

function summarizeInnings(innings: number, balls: readonly Delivery[], nameOf: (id: string) => string | null): InningsSummary {
  const batters = new Map<string, BatterLine>();
  const bowlers = new Map<string, BowlerLine>();
  const batter = (id: string) => {
    let line = batters.get(id);
    if (line === undefined) {
      line = { id, runs: 0, balls: 0, fours: 0, sixes: 0, dismissal: null };
      batters.set(id, line);
    }
    return line;
  };
  const summary: InningsSummary = {
    innings,
    runs: 0,
    wickets: 0,
    legalBalls: 0,
    extras: { wides: 0, noBalls: 0, byes: 0, legByes: 0, total: 0 },
    fours: 0,
    sixes: 0,
    dotBalls: 0,
    batters: [],
    bowlers: [],
    fallOfWickets: [],
    partnership: { runs: 0, balls: 0 },
    overRuns: new Map(),
  };

  for (const ball of balls) {
    const isLegal = ball.widePenalty === 0 && ball.noBallPenalty === 0;
    const striker = batter(ball.strikerId);
    batter(ball.nonStrikerId);
    if (ball.widePenalty === 0) striker.balls += 1;
    striker.runs += ball.runsBat;
    if (ball.runsBat === 4) {
      striker.fours += 1;
      summary.fours += 1;
    }
    if (ball.runsBat === 6) {
      striker.sixes += 1;
      summary.sixes += 1;
    }

    let bowler = bowlers.get(ball.bowlerId);
    if (bowler === undefined) {
      bowler = { id: ball.bowlerId, legalBalls: 0, runs: 0, wickets: 0, wides: 0, noBalls: 0 };
      bowlers.set(ball.bowlerId, bowler);
    }
    if (isLegal) bowler.legalBalls += 1;
    bowler.runs += ball.runsBat + ball.widePenalty + ball.wideCompletedRuns + ball.noBallPenalty;
    bowler.wides += ball.widePenalty;
    bowler.noBalls += ball.noBallPenalty;

    const wides = ball.widePenalty + ball.wideCompletedRuns;
    summary.extras.wides += wides;
    summary.extras.noBalls += ball.noBallPenalty;
    summary.extras.byes += ball.byeRuns;
    summary.extras.legByes += ball.legByeRuns;
    summary.extras.total += wides + ball.noBallPenalty + ball.byeRuns + ball.legByeRuns;
    const total = ball.runsBat + wides + ball.noBallPenalty + ball.byeRuns + ball.legByeRuns;
    if (isLegal && total === 0) summary.dotBalls += 1;
    summary.overRuns.set(ball.over, (summary.overRuns.get(ball.over) ?? 0) + total);

    summary.partnership.runs += total;
    if (isLegal) summary.partnership.balls += 1;

    if (ball.wicketType !== null) {
      const outId = ball.playerOutId ?? ball.strikerId;
      const credited = ball.wicketType !== "runOut";
      const bowlerName = nameOf(ball.bowlerId) ?? ball.bowlerId;
      batter(outId).dismissal = `${DISMISSAL_TEXT[ball.wicketType]}${credited ? `, bowler ${bowlerName}` : ""}`;
      if (credited) bowler.wickets += 1;
      summary.fallOfWickets.push(`${ball.runsAfter}-${ball.wicketsAfter} (${nameOf(outId) ?? outId}, ${oversOf(ball.legalBallsAfter)} overs)`);
      summary.partnership = { runs: 0, balls: 0 };
    }
    summary.runs = ball.runsAfter;
    summary.wickets = ball.wicketsAfter;
    summary.legalBalls = ball.legalBallsAfter;
  }
  summary.batters = [...batters.values()];
  summary.bowlers = [...bowlers.values()];
  return summary;
}

export function computeMatchFacts(input: StatsInput): MatchFacts {
  const facts: Fact[] = [];
  const add = (key: string, label: string, value: FactValue | null | undefined) => {
    if (value === null || value === undefined) return;
    facts.push({ key, label, value });
  };
  const { match, state, config, nameOf } = input;
  const name = (id: string) => nameOf(id) ?? id;
  const teamFor = (innings: number) => (innings % 2 === 1 ? match.team1 : match.team2);

  add("match.name", "Match name", match.name);
  add("match.status", "Match status (LIVE, COMPLETED or UPCOMING)", match.status);
  add("match.format", "Format", match.format);
  add("match.venue", "Venue", match.venue);
  add("match.team1", "Team 1 (bats first)", match.team1?.name);
  add("match.team2", "Team 2 (bats second)", match.team2?.name);
  if (input.latestResult !== null) {
    add("previousResult.summary", `Result of the most recently completed game (loop ${input.latestResult.loopNo})`, input.latestResult.summary);
  }

  if (state === null || config === null) return { matchId: match.id, asOfSeq: null, facts };

  add("match.loop", "Current game number of the looping demo match", state.loopNo);
  add("match.maxOvers", "Overs per innings", config.maxLegalBalls / 6);
  add("match.maxWickets", "Wickets per innings", config.maxWickets);

  const inningsNumbers = new Set<number>([...input.balls.map((b) => b.innings), state.innings]);
  for (const innings of [...inningsNumbers].sort((a, b) => a - b)) {
    const balls = input.balls.filter((b) => b.loopNo === state.loopNo && b.innings === innings);
    const s = summarizeInnings(innings, balls, nameOf);
    const current = innings === state.innings;
    if (current) {
      // The MatchState is authoritative for the innings in progress.
      s.runs = state.runs;
      s.wickets = state.wickets;
      s.legalBalls = state.legalBalls;
    }
    const p = `inn${innings}`;
    const team = teamFor(innings);
    const label = (text: string) => `${text} (innings ${innings}${team ? `, ${team.name} batting` : ""})`;
    add(`${p}.status`, label("Innings status"), current ? "in progress" : "completed");
    add(`${p}.battingTeam`, label("Batting team"), team?.name);
    add(`${p}.bowlingTeam`, label("Bowling team"), teamFor(innings + 1)?.name);
    add(`${p}.score`, label("Score, runs/wickets"), `${s.runs}/${s.wickets}`);
    add(`${p}.runs`, label("Runs"), s.runs);
    add(`${p}.wickets`, label("Wickets lost"), s.wickets);
    add(`${p}.overs`, label("Overs bowled"), oversOf(s.legalBalls));
    add(`${p}.legalBalls`, label("Legal balls bowled"), s.legalBalls);
    add(`${p}.runRate`, label("Run rate, runs per over"), s.legalBalls === 0 ? 0 : round2((s.runs * 6) / s.legalBalls));
    add(`${p}.extras`, label("Extras in total"), s.extras.total);
    add(`${p}.extras.wides`, label("Wide runs"), s.extras.wides);
    add(`${p}.extras.noBalls`, label("No-balls"), s.extras.noBalls);
    add(`${p}.extras.byes`, label("Byes"), s.extras.byes);
    add(`${p}.extras.legByes`, label("Leg byes"), s.extras.legByes);
    add(`${p}.fours`, label("Fours hit"), s.fours);
    add(`${p}.sixes`, label("Sixes hit"), s.sixes);
    add(`${p}.dotBalls`, label("Dot balls"), s.dotBalls);
    add(`${p}.fallOfWickets`, label("Fall of wickets, score-wicket (batter, overs)"), s.fallOfWickets.length === 0 ? "none" : s.fallOfWickets.join("; "));

    for (const b of s.batters) {
      const k = `${p}.batter.${b.id}`;
      const who = name(b.id);
      add(`${k}.name`, label(`Batter ${who}: name`), who);
      add(`${k}.runs`, label(`${who}: runs`), b.runs);
      add(`${k}.balls`, label(`${who}: balls faced`), b.balls);
      add(`${k}.fours`, label(`${who}: fours`), b.fours);
      add(`${k}.sixes`, label(`${who}: sixes`), b.sixes);
      if (b.balls > 0) add(`${k}.strikeRate`, label(`${who}: strike rate, runs per 100 balls`), round2((b.runs * 100) / b.balls));
      add(`${k}.status`, label(`${who}: how out`), b.dismissal ?? "not out");
    }
    const topScorer = [...s.batters].sort((a, b) => b.runs - a.runs || a.balls - b.balls)[0];
    if (topScorer !== undefined && topScorer.runs > 0) add(`${p}.topScorer`, label("Top scorer so far"), `${name(topScorer.id)}, ${topScorer.runs} runs`);

    for (const b of s.bowlers) {
      const k = `${p}.bowler.${b.id}`;
      const who = name(b.id);
      add(`${k}.name`, label(`Bowler ${who}: name`), who);
      add(`${k}.overs`, label(`${who}: overs bowled`), oversOf(b.legalBalls));
      add(`${k}.runs`, label(`${who}: runs conceded`), b.runs);
      add(`${k}.wickets`, label(`${who}: wickets taken`), b.wickets);
      if (b.legalBalls > 0) add(`${k}.economy`, label(`${who}: economy, runs per over`), round2((b.runs * 6) / b.legalBalls));
      add(`${k}.wides`, label(`${who}: wides bowled`), b.wides);
      add(`${k}.noBalls`, label(`${who}: no-balls bowled`), b.noBalls);
    }
    const best = [...s.bowlers].sort((a, b) => b.wickets - a.wickets || a.runs - b.runs)[0];
    if (best !== undefined && best.wickets > 0) add(`${p}.bestBowling`, label("Best bowling so far"), `${name(best.id)}, ${best.wickets}/${best.runs}`);

    if (current) {
      add("current.innings", "Innings in progress", innings);
      add("current.striker", "Batter on strike", name(state.strikerId));
      add("current.nonStriker", "Batter at the non-striker's end", name(state.nonStrikerId));
      if (state.currentBowlerId !== null) add("current.bowler", "Bowler of the over in progress", name(state.currentBowlerId));
      add("current.partnership.runs", "Current partnership, runs", s.partnership.runs);
      add("current.partnership.balls", "Current partnership, legal balls", s.partnership.balls);
      const overInProgress = Math.floor(s.legalBalls / 6);
      if (s.legalBalls % 6 > 0) add("current.thisOver.runs", `Runs so far in over ${overInProgress + 1}`, s.overRuns.get(overInProgress) ?? 0);
      if (overInProgress > 0 && s.overRuns.has(overInProgress - 1)) {
        add("current.lastOver.runs", `Runs in the last completed over (over ${overInProgress})`, s.overRuns.get(overInProgress - 1)!);
      }
      const ballsRemaining = config.maxLegalBalls - s.legalBalls;
      add("current.ballsRemaining", "Legal balls remaining in the innings", ballsRemaining);
      add("current.oversRemaining", "Overs remaining in the innings", oversOf(ballsRemaining));
      if (state.target !== null) {
        const needed = Math.max(0, state.target - s.runs);
        add("current.target", "Target: the score the chasing side must reach", state.target);
        add("current.runsNeeded", "Runs still needed to win", needed);
        if (ballsRemaining > 0) add("current.requiredRunRate", "Required run rate, runs per over", round2((needed * 6) / ballsRemaining));
        add("current.wicketsInHand", "Wickets in hand of the chasing side", config.maxWickets - s.wickets);
      }
    }
  }

  return { matchId: match.id, asOfSeq: state.lastSeq, facts };
}
