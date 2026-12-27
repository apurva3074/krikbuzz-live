/**
 * The scripted preview match shown on the home page (Strikers v Titans).
 * It is an illustration of what a live match looks like, not real data:
 * a fixed script of deliveries that the page plays back one at a time.
 * Ported from the design in claudedesigns/Home, desktop-html.
 */

export type Ball = number | 'W'

type Script = readonly [ball: Ball, who: string, text: string]

const BALLS: readonly Script[] = [
  [0, 'Okafor to Menon', 'Slower ball, pushed back to the bowler.'],
  ['W', 'Okafor to Menon', 'Out! Skied to long-on. Menon goes for 61.'],
  [2, 'Okafor to Sandhu', 'Worked behind square, quick between the wickets.'],
  [6, 'Okafor to Sandhu', 'Full, and hit flat over long-off.'],
  [1, 'Brandt to Whitlock', 'Dropped into the off side for a single.'],
  [0, 'Brandt to Sandhu', 'Beaten outside off stump.'],
  [4, 'Brandt to Sandhu', 'Short and wide, cut past point.'],
  [1, 'Brandt to Sandhu', 'Yorker, dug out to mid-on.'],
  [2, 'Brandt to Whitlock', 'Chipped over cover, they come back for two.'],
  [1, 'Brandt to Whitlock', 'Nudged to fine leg to keep the strike.'],
]

/** How many scripted deliveries there are; the page loops back to 0 after the last. */
export const PREVIEW_LENGTH = BALLS.length

const EARLIER: readonly (readonly [over: string, ball: Ball, who: string, text: string])[] = [
  ['15.2', 6, 'Brandt to Whitlock', 'Slog-swept over midwicket.'],
  ['15.3', 0, 'Brandt to Whitlock', 'Good length, defended.'],
  ['15.4', 1, 'Brandt to Whitlock', 'Tucked off the hip to deep square.'],
  ['15.5', 4, 'Brandt to Menon', 'Driven straight, no need to run.'],
  ['15.6', 0, 'Brandt to Menon', 'Wide yorker, left alone.'],
  ['16.1', 1, 'Okafor to Whitlock', 'Clipped to deep midwicket.'],
  ['16.2', 4, 'Okafor to Menon', 'Slapped through extra cover for four.'],
]

/** Runs in overs 1–16, already bowled when the preview starts. */
const PAST = [6, 9, 4, 11, 13, 7, 5, 8, 3, 10, 9, 12, 6, 14, 8, 12]
const PAST_WICKET_OVERS = [3, 9, 13]

export const RANGES = [
  { label: '0–6', min: 0, max: 6 },
  { label: '7–12', min: 7, max: 12 },
  { label: '13+', min: 13, max: 99 },
] as const

export type RangeLabel = (typeof RANGES)[number]['label']

/** The share of fans on each range, by the over being predicted. */
const SPLIT: Record<number, readonly string[]> = { 18: ['33%', '51%', '16%'], 19: ['28%', '47%', '25%'] }

export interface Batter {
  name: string
  runs: number
  balls: number
  facing: boolean
}

export interface FeedItem {
  over: string
  ball: Ball
  who: string
  text: string
}

export interface Bar {
  over: number
  runs: number | null
  wicket: boolean
  current: boolean
}

export interface PreviewState {
  runs: number
  wickets: number
  legalBalls: number
  batters: [Batter, Batter]
  bowler: { name: string; wickets: number; runs: number; balls: number }
  /** The over being bowled, and its deliveries so far. */
  over: number
  thisOver: Ball[]
  /** Newest first. */
  feed: FeedItem[]
  bars: Bar[]
}

const ballRuns = (b: Ball) => (b === 'W' ? 0 : b)
export const sumRuns = (balls: readonly Ball[]) => balls.reduce<number>((t, b) => t + ballRuns(b), 0)

/** The match after the first `n` scripted deliveries. */
export function previewAt(n: number): PreviewState {
  let runs = 142
  let wickets = 3
  const men: Record<string, { name: string; runs: number; balls: number }> = {
    Menon: { name: 'R. Menon', runs: 61, balls: 38 },
    Whitlock: { name: 'D. Whitlock', runs: 24, balls: 15 },
    Sandhu: { name: 'K. Sandhu', runs: 0, balls: 0 },
  }
  const bowlers: Record<string, { name: string; wickets: number; runs: number; balls: number }> = {
    Okafor: { name: 'S. Okafor', wickets: 1, runs: 31, balls: 20 },
    Brandt: { name: 'T. Brandt', wickets: 1, runs: 19, balls: 12 },
  }
  const feed: FeedItem[] = EARLIER.map(([over, ball, who, text]) => ({ over, ball, who, text }))
  const overs: Record<number, Ball[]> = { 17: [1, 4], 18: [] }
  let striker = 'Menon'
  let bowler = 'Okafor'

  for (let i = 0; i < Math.min(n, BALLS.length); i++) {
    const [ball, who, text] = BALLS[i]!
    const [bowlerKey = bowler, batterKey = striker] = who.split(' to ')
    bowler = bowlerKey
    striker = batterKey
    const r = ballRuns(ball)
    const index = 98 + i // legal balls before this delivery
    runs += r
    men[striker]!.runs += r
    men[striker]!.balls++
    bowlers[bowler]!.runs += r
    bowlers[bowler]!.balls++
    overs[Math.floor(index / 6) + 1]!.push(ball)
    feed.push({ over: `${Math.floor(index / 6)}.${(index % 6) + 1}`, ball, who, text })
    if (ball === 'W') {
      wickets++
      bowlers[bowler]!.wickets++
    }
  }

  const legalBalls = 98 + Math.min(n, BALLS.length)
  const over = n > 4 ? 18 : 17
  const pair = [wickets > 3 ? 'Sandhu' : 'Menon', 'Whitlock'] as const
  // Who faces next: the batter named on the next scripted ball (or the last one).
  const next = BALLS[Math.min(n, BALLS.length - 1)]![1].split(' to ')[1]
  const facing = n >= BALLS.length ? striker : next

  const bars: Bar[] = []
  for (let o = 1; o <= 20; o++) {
    const live = overs[o]
    const value = o <= 16 ? PAST[o - 1]! : live && live.length > 0 ? sumRuns(live) : null
    bars.push({ over: o, runs: value, wicket: PAST_WICKET_OVERS.includes(o) || (live?.includes('W') ?? false), current: o === over })
  }

  return {
    runs,
    wickets,
    legalBalls,
    batters: [
      { ...men[pair[0]]!, facing: facing === pair[0] },
      { ...men[pair[1]]!, facing: facing === pair[1] },
    ],
    bowler: bowlers[bowler]!,
    over,
    thisOver: overs[over]!,
    feed: feed.slice(-7).reverse(),
    bars,
  }
}

export function fanSplit(target: number): readonly string[] {
  return SPLIT[target] ?? SPLIT[18]!
}

/** "No run", "Four", "Wicket"… */
export function ballWord(b: Ball): string {
  if (b === 'W') return 'Wicket'
  if (b === 0) return 'No run'
  if (b === 1) return '1 run'
  if (b === 4) return 'Four'
  if (b === 6) return 'Six'
  return `${b} runs`
}

/** The text the prediction panel shows under its options. */
export function callText(state: PreviewState, picks: Partial<Record<number, RangeLabel>>): string {
  const target = state.over + 1
  const locked = picks[state.over]
  if (locked) {
    const got = sumRuns(state.thisOver)
    const range = RANGES.find((r) => r.label === locked)!
    if (state.thisOver.length < 6) return `Over ${state.over}: you called ${locked}. ${got} ${got === 1 ? 'run' : 'runs'} so far.`
    return got >= range.min && got <= range.max ? `Over ${state.over} went for ${got}. You called it!` : `Over ${state.over} went for ${got}. You called ${locked}.`
  }
  const mine = picks[target]
  return mine ? `You called ${mine}. Change it until over ${target} starts.` : `Pick before over ${target} starts.`
}
