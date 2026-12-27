/**
 * Test-only scripted deliveries, built into ball events shaped exactly like
 * the backend's (realtime.messages.ts toBallEvent). Each script names the
 * crease positions BEFORE every delivery, as the simulator writes them; the
 * builder fills in only the summary columns (extraRuns, totalRuns, isLegal,
 * isWicket, extraType, ballInOver) and running totals, with the backend
 * mappers' formulas.
 *
 * The scripted positions were checked by replaying these scenarios through
 * the backend scoring engine (applyDelivery), which rejects any delivery
 * whose striker/non-striker/bowler do not match its state.
 *
 * Type-only imports: this file must stay runnable without a bundler.
 */
import type { BallEvent, ExtraType, WicketType } from '../../api/types/ball'

export interface ScriptedDelivery {
  strikerId: string
  nonStrikerId: string
  bowlerId: string
  runsBat?: number
  widePenalty?: 0 | 1
  wideCompletedRuns?: number
  noBallPenalty?: 0 | 1
  byeRuns?: number
  legByeRuns?: number
  wicketType?: WicketType | null
  playerOutId?: string | null
  nextBatterId?: string | null
}

export interface InningsStart {
  matchId: string
  loopNo: number
  innings: 1 | 2
  /** seq of the first scripted delivery. */
  firstSeq: number
  runs: number
  wickets: number
  legalBalls: number
}

/** Fictional display names for the demo player ids (team1-p01 … team2-p11). */
export function testPlayerName(playerId: string): string {
  const match = /^team([12])-p(\d\d)$/.exec(playerId)
  if (match === null) return `Player ${playerId}`
  return `${match[1] === '1' ? 'Comets' : 'Hawks'} Player ${Number(match[2])}`
}

function extraTypeOf(d: Required<ScriptedDelivery>): ExtraType | null {
  if (d.widePenalty === 1) return 'WIDE'
  if (d.noBallPenalty === 1) return 'NO_BALL'
  if (d.byeRuns > 0) return 'BYE'
  if (d.legByeRuns > 0) return 'LEG_BYE'
  return null
}

export function scriptInnings(
  start: InningsStart,
  deliveries: readonly ScriptedDelivery[],
  nameOf: (playerId: string) => string | null = testPlayerName,
): BallEvent[] {
  let runs = start.runs
  let wickets = start.wickets
  let legalBalls = start.legalBalls
  return deliveries.map((script, i) => {
    const d: Required<ScriptedDelivery> = {
      runsBat: 0,
      widePenalty: 0,
      wideCompletedRuns: 0,
      noBallPenalty: 0,
      byeRuns: 0,
      legByeRuns: 0,
      wicketType: null,
      playerOutId: null,
      nextBatterId: null,
      ...script,
    }
    const extraRuns = d.widePenalty + d.wideCompletedRuns + d.noBallPenalty + d.byeRuns + d.legByeRuns
    const totalRuns = d.runsBat + extraRuns
    const isLegal = d.widePenalty === 0 && d.noBallPenalty === 0
    const legalBallsBefore = legalBalls
    runs += totalRuns
    wickets += d.wicketType === null ? 0 : 1
    legalBalls += isLegal ? 1 : 0
    return {
      type: 'ball',
      matchId: start.matchId,
      seq: start.firstSeq + i,
      loopNo: start.loopNo,
      innings: start.innings,
      over: Math.floor(legalBallsBefore / 6),
      ballInOver: (legalBallsBefore % 6) + 1,
      strikerId: d.strikerId,
      nonStrikerId: d.nonStrikerId,
      bowlerId: d.bowlerId,
      runsBat: d.runsBat,
      widePenalty: d.widePenalty,
      wideCompletedRuns: d.wideCompletedRuns,
      noBallPenalty: d.noBallPenalty,
      byeRuns: d.byeRuns,
      legByeRuns: d.legByeRuns,
      extraRuns,
      totalRuns,
      extraType: extraTypeOf(d),
      isLegal,
      isWicket: d.wicketType !== null,
      wicketType: d.wicketType,
      playerOutId: d.playerOutId,
      nextBatterId: d.nextBatterId,
      strikerName: nameOf(d.strikerId),
      nonStrikerName: nameOf(d.nonStrikerId),
      bowlerName: nameOf(d.bowlerId),
      playerOutName: d.playerOutId === null ? null : nameOf(d.playerOutId),
      runsAfter: runs,
      wicketsAfter: wickets,
      legalBallsAfter: legalBalls,
    }
  })
}

const P = (team: 1 | 2, n: number) => `team${team}-p${String(n).padStart(2, '0')}`

/**
 * Scenario 1 — the first 11 deliveries of the match (loop 1, innings 1, from
 * 0/0): a single, a dot, a wide, a four, a no-ball with a run, a leg bye,
 * two runs, a bye that ends the over, then in over 2 a caught wicket, a
 * run-out of the non-striker after a run, and a wide with a completed run.
 */
export const OPENING_START: InningsStart = { matchId: 'demo', loopNo: 1, innings: 1, firstSeq: 1, runs: 0, wickets: 0, legalBalls: 0 }
export const OPENING_SCRIPT: readonly ScriptedDelivery[] = [
  { strikerId: P(1, 1), nonStrikerId: P(1, 2), bowlerId: P(2, 11), runsBat: 1 }, // 1: single -> rotate
  { strikerId: P(1, 2), nonStrikerId: P(1, 1), bowlerId: P(2, 11) }, // 2: dot
  { strikerId: P(1, 2), nonStrikerId: P(1, 1), bowlerId: P(2, 11), widePenalty: 1 }, // 3: wide, no rotation
  { strikerId: P(1, 2), nonStrikerId: P(1, 1), bowlerId: P(2, 11), runsBat: 4 }, // 4: four, no rotation
  { strikerId: P(1, 2), nonStrikerId: P(1, 1), bowlerId: P(2, 11), noBallPenalty: 1, runsBat: 1 }, // 5: no-ball + 1 run -> rotate
  { strikerId: P(1, 1), nonStrikerId: P(1, 2), bowlerId: P(2, 11), legByeRuns: 1 }, // 6: leg bye -> rotate
  { strikerId: P(1, 2), nonStrikerId: P(1, 1), bowlerId: P(2, 11), runsBat: 2 }, // 7: two, no rotation
  { strikerId: P(1, 2), nonStrikerId: P(1, 1), bowlerId: P(2, 11), byeRuns: 1 }, // 8: bye on the 6th legal ball -> rotate, then over-end rotate
  { strikerId: P(1, 2), nonStrikerId: P(1, 1), bowlerId: P(2, 10), wicketType: 'caught', playerOutId: P(1, 2), nextBatterId: P(1, 3) }, // 9
  { strikerId: P(1, 3), nonStrikerId: P(1, 1), bowlerId: P(2, 10), runsBat: 1, wicketType: 'runOut', playerOutId: P(1, 1), nextBatterId: P(1, 4) }, // 10
  { strikerId: P(1, 4), nonStrikerId: P(1, 3), bowlerId: P(2, 10), widePenalty: 1, wideCompletedRuns: 1 }, // 11: wide + 1 run -> rotate
]
export const openingBalls = (nameOf?: (playerId: string) => string | null) => scriptInnings(OPENING_START, OPENING_SCRIPT, nameOf)

/**
 * Scenario 2 — the end of innings 1 at 9 wickets down after 10 overs
 * (seq 70): the last batter is bowled, so there is no next batter and the
 * innings ends. Then innings 2 opens (team 2 batting, target 58).
 */
export const LAST_WICKET_START: InningsStart = { matchId: 'demo', loopNo: 1, innings: 1, firstSeq: 70, runs: 57, wickets: 9, legalBalls: 60 }
export const LAST_WICKET_SCRIPT: readonly ScriptedDelivery[] = [
  { strikerId: P(1, 10), nonStrikerId: P(1, 11), bowlerId: P(2, 9), wicketType: 'bowled', playerOutId: P(1, 10) },
]
export const SECOND_INNINGS_START: InningsStart = { matchId: 'demo', loopNo: 1, innings: 2, firstSeq: 71, runs: 0, wickets: 0, legalBalls: 0 }
export const SECOND_INNINGS_SCRIPT: readonly ScriptedDelivery[] = [
  { strikerId: P(2, 1), nonStrikerId: P(2, 2), bowlerId: P(1, 11), runsBat: 3 },
]

/**
 * Scenario 3 — loop transition: innings 2 of loop 1 ends when its last
 * batter is stumped off a wide (seq 150), and loop 2's first innings opens
 * with team 1 batting again.
 */
export const LOOP_END_START: InningsStart = { matchId: 'demo', loopNo: 1, innings: 2, firstSeq: 150, runs: 40, wickets: 9, legalBalls: 70 }
export const LOOP_END_SCRIPT: readonly ScriptedDelivery[] = [
  { strikerId: P(2, 11), nonStrikerId: P(2, 4), bowlerId: P(1, 8), widePenalty: 1, wicketType: 'stumped', playerOutId: P(2, 11) },
]
export const NEXT_LOOP_START: InningsStart = { matchId: 'demo', loopNo: 2, innings: 1, firstSeq: 151, runs: 0, wickets: 0, legalBalls: 0 }
export const NEXT_LOOP_SCRIPT: readonly ScriptedDelivery[] = [{ strikerId: P(1, 1), nonStrikerId: P(1, 2), bowlerId: P(2, 11) }]

/**
 * Dot balls only: strike changes just at the end of each over, and the two
 * bowlers alternate overs (the engine forbids consecutive overs).
 */
export function dotBallScript(count: number, batters: readonly [string, string], bowlers: readonly [string, string], legalBallsBefore = 0): ScriptedDelivery[] {
  let [strikerId, nonStrikerId] = batters
  return Array.from({ length: count }, (_, i) => {
    const legalBefore = legalBallsBefore + i
    const delivery: ScriptedDelivery = { strikerId, nonStrikerId, bowlerId: bowlers[Math.floor(legalBefore / 6) % 2]! }
    if ((legalBefore + 1) % 6 === 0) [strikerId, nonStrikerId] = [nonStrikerId, strikerId]
    return delivery
  })
}

/**
 * A raw GET /api/matches entry for the demo match whose persisted state is
 * the score after `ball` (the summary as the backend would send it then).
 * Team 1 bats in odd innings, team 2 in even ones.
 */
export function summaryPayloadAfter(ball: BallEvent, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const team1Bats = ball.innings % 2 === 1
  return {
    id: ball.matchId,
    name: 'Krikbuzz Live Demo Match',
    status: 'LIVE',
    venue: 'Krikbuzz Oval',
    format: 'T20',
    startsAt: null,
    latestResult: null,
    teams: [
      { id: 'team1', name: 'Coastal Comets', shortName: 'COM', batting: team1Bats },
      { id: 'team2', name: 'Highland Hawks', shortName: 'HAW', batting: !team1Bats },
    ],
    battingTeamId: team1Bats ? 'team1' : 'team2',
    innings: ball.innings,
    runs: ball.runsAfter,
    wickets: ball.wicketsAfter,
    legalBalls: ball.legalBallsAfter,
    runRate: ball.legalBallsAfter === 0 ? 0 : Math.round(((ball.runsAfter * 6) / ball.legalBallsAfter) * 100) / 100,
    lastSeq: ball.seq,
    ...overrides,
  }
}
