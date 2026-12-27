import { useEffect, useState } from 'react'
import { OVERS, overTotal } from './overGameRules'

function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/** The pause before the first ball, between balls, and after the last ball of an over. */
const FIRST_BALL_MS = 600
const NEXT_BALL_MS = 950
const OVER_END_MS = 2600

/**
 * The hero's cricket ground: scripted overs play out ball by ball on a loop
 * (or one finished over, standing still, when motion is reduced).
 */
export function OverGame() {
  const [reduced] = useState(prefersReducedMotion)
  const [state, setState] = useState({ over: 0, shown: reduced ? 6 : 0 })

  useEffect(() => {
    if (reduced) return
    const delay = state.shown === 0 ? FIRST_BALL_MS : state.shown < 6 ? NEXT_BALL_MS : OVER_END_MS
    const timer = window.setTimeout(
      () => setState((s) => (s.shown < 6 ? { ...s, shown: s.shown + 1 } : { over: (s.over + 1) % OVERS.length, shown: 0 })),
      delay,
    )
    return () => window.clearTimeout(timer)
  }, [reduced, state.shown])

  const total = overTotal({ ...state, pick: null })
  const shots = OVERS[state.over]!.slice(0, state.shown)

  return (
    <div className="min-w-0">
      <svg
        role="img"
        aria-label={`Cricket ground from above, showing where each ball of an over went. ${total} ${total === 1 ? 'run' : 'runs'} so far.`}
        viewBox="0 0 600 460"
        className="block h-auto w-full"
      >
        <ellipse cx="300" cy="230" rx="290" ry="222" fill="#1E7A4C" />
        <ellipse cx="300" cy="230" rx="238" ry="182" fill="#1A7046" />
        <ellipse cx="300" cy="230" rx="186" ry="142" fill="#1E7A4C" />
        <ellipse cx="300" cy="230" rx="120" ry="92" fill="#1A7046" />
        <ellipse cx="300" cy="230" rx="274" ry="207" fill="none" stroke="#FFFFFF" strokeWidth="5" />
        <ellipse cx="300" cy="230" rx="160" ry="122" fill="none" stroke="#FFFFFF" strokeWidth="2" strokeDasharray="9 9" />
        <rect x="283" y="166" width="34" height="128" fill="#E8CF97" />
        <path d="M279 180h42M279 280h42" stroke="#FFFFFF" strokeWidth="2.5" />
        <path d="M294 172v-7M300 172v-7M306 172v-7M294 295v-7M300 295v-7M306 295v-7" stroke="#10211A" strokeWidth="3" />
        {[
          [300, 60],
          [120, 120],
          [480, 130],
          [200, 225],
          [405, 215],
          [95, 300],
          [505, 285],
          [215, 385],
          [400, 395],
        ].map(([cx, cy]) => (
          <circle key={`${cx}-${cy}`} cx={cx} cy={cy} r="6" fill="#FFFFFF" />
        ))}
        {shots.map((s, i) => {
          const big = s.ball === 4 || s.ball === 6
          const wicket = s.ball === 'W'
          // Only the newest ball animates.
          const live = !reduced && i === state.shown - 1
          return (
            <g key={`${state.over}-${i}`}>
              <line
                x1="300"
                y1="276"
                x2={s.x}
                y2={s.y}
                pathLength={1}
                stroke={big ? '#FFCE1F' : '#FFFFFF'}
                strokeWidth="4"
                strokeLinecap="round"
                strokeDasharray="1"
                className={live ? 'motion-safe:animate-[shot-in_520ms_ease-out]' : undefined}
              />
              <g className={live ? 'motion-safe:animate-[land-in_620ms_ease-out]' : undefined}>
                <circle cx={s.x} cy={s.y} r="19" fill={wicket ? '#C4122F' : big ? '#FFCE1F' : '#FFFFFF'} stroke="#10211A" strokeWidth="3" />
                <text
                  x={s.x}
                  y={s.y + 9}
                  textAnchor="middle"
                  fontFamily="'Barlow Condensed', 'Arial Narrow', sans-serif"
                  fontWeight="700"
                  fontSize="25"
                  fill={wicket ? '#FFFFFF' : '#10211A'}
                >
                  {s.ball === 0 ? '•' : String(s.ball)}
                </text>
              </g>
            </g>
          )
        })}
      </svg>
    </div>
  )
}
