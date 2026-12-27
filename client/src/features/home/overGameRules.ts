/**
 * The "try one here" prediction game in the home page hero: pick a range of
 * runs, then watch a scripted over play out on the ground and see how many
 * points the pick would have scored. A demo of how predictions work, not a
 * real match. Ported from claudedesigns/Home, desktop-html.
 */

export type GameBall = number | 'W'

/** One delivery: its result and where it lands on the 600×460 ground. */
export interface Shot {
  ball: GameBall
  x: number
  y: number
}

const shot = (ball: GameBall, x: number, y: number): Shot => ({ ball, x, y })

export const OVERS: readonly (readonly Shot[])[] = [
  [shot(1, 205, 165), shot(4, 40, 163), shot(0, 334, 238), shot(2, 440, 95), shot(1, 395, 320), shot(0, 262, 246)],
  [shot(0, 336, 240), shot(6, 548, 52), shot(1, 190, 285), shot(4, 552, 312), shot(1, 268, 130), shot(2, 150, 372)],
  [shot(0, 264, 244), shot(1, 410, 262), shot('W', 300, 318), shot(1, 215, 330), shot(2, 452, 352), shot(0, 338, 236)],
]

export const GAME_RANGES = [
  { label: '0–5', min: 0, max: 5 },
  { label: '6–10', min: 6, max: 10 },
  { label: '11+', min: 11, max: 99 },
] as const

export interface GameState {
  /** Index into OVERS. */
  over: number
  /** Deliveries of that over shown so far (0–6). */
  shown: number
  /** Index into GAME_RANGES, once the visitor has picked. */
  pick: number | null
}

export const INITIAL_GAME: GameState = { over: 0, shown: 6, pick: null }

const runs = (n: number) => `${n} ${n === 1 ? 'run' : 'runs'}`

export function overTotal(state: GameState): number {
  return OVERS[state.over]!.slice(0, state.shown).reduce<number>((t, s) => t + (s.ball === 'W' ? 0 : s.ball), 0)
}

/** True while an over is being played out after a pick (the options are disabled). */
export function isPlaying(state: GameState): boolean {
  return state.pick !== null && state.shown < 6
}

/** Picking starts the next over from its first ball (or shows it whole when motion is reduced). */
export function pickRange(state: GameState, pick: number, reducedMotion: boolean): GameState {
  if (isPlaying(state)) return state
  return { over: (state.over + 1) % OVERS.length, shown: reducedMotion ? 6 : 0, pick }
}

/** Points for a pick: 10 for the right range, 3 for the one next to it. */
export function points(state: GameState): number {
  if (state.pick === null) return 0
  const total = overTotal(state)
  const right = GAME_RANGES.findIndex((r) => total >= r.min && total <= r.max)
  const gap = Math.abs(right - state.pick)
  return gap === 0 ? 10 : gap === 1 ? 3 : 0
}

/** The two lines of the card under the ground. */
export function gameMessage(state: GameState): { head: string; sub: string } {
  const total = overTotal(state)
  if (state.pick === null) return { head: 'How many runs off the next over?', sub: `Try one here. The last over went for ${total}.` }
  const called = GAME_RANGES[state.pick]!.label
  if (isPlaying(state)) {
    return {
      head: state.shown ? `${runs(total)} off ${state.shown} ${state.shown === 1 ? 'ball' : 'balls'}` : 'Here comes the over',
      sub: `You called ${called}.`,
    }
  }
  const p = points(state)
  return {
    head: p === 10 ? 'You called it. 10 points!' : p === 3 ? 'So close. 3 points.' : 'Not this time. 0 points.',
    sub: `The over went for ${total}. Pick again for the next one.`,
  }
}
