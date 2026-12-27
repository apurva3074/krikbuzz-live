import type { BallEvent } from '../../api/types/ball'

export interface BattingLine {
  id: string
  name: string
  /** "not out", "b Arjun Mehta", "caught, b …", "run out", … */
  dismissal: string
  out: boolean
  runs: number
  balls: number
  fours: number
  sixes: number
  /** Runs per 100 balls, 1 decimal; null before a ball faced. */
  strikeRate: number | null
}

export interface BowlingLine {
  id: string
  name: string
  legalBalls: number
  runs: number
  wickets: number
  /** Runs per six legal balls, 2 decimals; null before a legal ball. */
  economy: number | null
}

export interface InningsCard {
  innings: 1 | 2
  batting: BattingLine[]
  bowling: BowlingLine[]
  extras: { total: number; wides: number; noBalls: number; byes: number; legByes: number }
  total: { runs: number; wickets: number; legalBalls: number }
}

const DISMISSAL: Record<string, (bowler: string) => string> = {
  bowled: (b) => `b ${b}`,
  caught: (b) => `caught, b ${b}`,
  lbw: (b) => `lbw b ${b}`,
  stumped: (b) => `stumped, b ${b}`,
  hitWicket: (b) => `hit wicket b ${b}`,
  runOut: () => 'run out',
}

/** The balls of one loop (the latest, unless given), in seq order. */
export function ballsOfLoop(balls: readonly BallEvent[], loopNo?: number): BallEvent[] {
  if (balls.length === 0) return []
  const loop = loopNo ?? balls.at(-1)!.loopNo
  return balls.filter((b) => b.loopNo === loop)
}

/**
 * The batting and bowling card of each innings, from one loop's balls.
 * Batters are listed in the order they came in; bowlers in the order they
 * first bowled. Bowlers are charged every run but byes and leg byes, and
 * every wicket but a run out.
 */
export function buildScorecard(balls: readonly BallEvent[]): InningsCard[] {
  const cards: InningsCard[] = []
  for (const innings of [1, 2] as const) {
    const these = balls.filter((b) => b.innings === innings)
    if (these.length === 0) continue
    const batting = new Map<string, BattingLine>()
    const bowling = new Map<string, BowlingLine>()
    const extras = { total: 0, wides: 0, noBalls: 0, byes: 0, legByes: 0 }

    const batter = (id: string, name: string | null) => {
      let line = batting.get(id)
      if (!line) {
        line = { id, name: name ?? id, dismissal: 'not out', out: false, runs: 0, balls: 0, fours: 0, sixes: 0, strikeRate: null }
        batting.set(id, line)
      } else if (name && line.name === id) line.name = name
      return line
    }

    for (const b of these) {
      const striker = batter(b.strikerId, b.strikerName)
      batter(b.nonStrikerId, b.nonStrikerName)
      if (b.widePenalty === 0) striker.balls += 1
      striker.runs += b.runsBat
      if (b.runsBat === 4) striker.fours += 1
      if (b.runsBat === 6) striker.sixes += 1

      let bowler = bowling.get(b.bowlerId)
      if (!bowler) {
        bowler = { id: b.bowlerId, name: b.bowlerName ?? b.bowlerId, legalBalls: 0, runs: 0, wickets: 0, economy: null }
        bowling.set(b.bowlerId, bowler)
      }
      if (b.isLegal) bowler.legalBalls += 1
      bowler.runs += b.totalRuns - b.byeRuns - b.legByeRuns

      extras.total += b.extraRuns
      extras.wides += b.widePenalty + b.wideCompletedRuns
      extras.noBalls += b.noBallPenalty
      extras.byes += b.byeRuns
      extras.legByes += b.legByeRuns

      if (b.isWicket && b.playerOutId) {
        if (b.wicketType !== 'runOut') bowler.wickets += 1
        const out = batter(b.playerOutId, b.playerOutName)
        out.out = true
        out.dismissal = (DISMISSAL[b.wicketType ?? ''] ?? (() => 'out'))(bowler.name)
      }
      if (b.nextBatterId) batter(b.nextBatterId, null)
    }

    for (const line of batting.values()) line.strikeRate = line.balls > 0 ? Math.round((line.runs / line.balls) * 1000) / 10 : null
    for (const line of bowling.values()) line.economy = line.legalBalls > 0 ? Math.round(((line.runs * 6) / line.legalBalls) * 100) / 100 : null

    const last = these.at(-1)!
    cards.push({
      innings,
      // A batter who came in but never faced or was out at the end stays listed; one who never came in is never added.
      batting: [...batting.values()],
      bowling: [...bowling.values()],
      extras,
      total: { runs: last.runsAfter, wickets: last.wicketsAfter, legalBalls: last.legalBallsAfter },
    })
  }
  return cards
}
