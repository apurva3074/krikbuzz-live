import { useState } from 'react'
import type { Team } from '../../../api/types/match'
import { formatOvers } from '../../../lib/format'
import type { InningsLimits, LiveScore } from '../state/liveMatch.types'

export interface ScoreboardProps {
  score: LiveScore | null
  battingTeam: Team | null
  target: number | null
  limits: InningsLimits | null
}

const condensed = 'font-display font-bold'

function Stat({ label, value, suffix }: { label: string; value: string; suffix?: string }) {
  return (
    <div>
      <dt className="text-label text-kb-mute">{label}</dt>
      <dd className={`${condensed} text-stat leading-[1.1] tabular-nums`}>
        {value}
        {suffix && <span className="text-xl text-kb-mute"> {suffix}</span>}
      </dd>
    </div>
  )
}

/**
 * The score as white flip plates (wickets in red), as in the Match design.
 * Each digit flips when it changes. Screen readers get the plain score.
 */
function ScorePlates({ runs, wickets }: { runs: number; wickets: number }) {
  const text = `${runs}/${wickets}`
  // The score before the latest change, to flip only the digits that changed.
  const [shown, setShown] = useState({ text, was: text })
  if (shown.text !== text) setShown({ text, was: shown.text })
  const was = shown.text !== text ? shown.text : shown.was
  const slash = text.indexOf('/')
  return (
    <div className="flex items-center gap-1.5 [perspective:700px] max-sm:mt-0.5 max-sm:gap-2">
      <span className="sr-only">{text}</span>
      {text.split('').map((d, i) =>
        d === '/' ? (
          <span
            key={i}
            aria-hidden="true"
            className={`${condensed} inline-flex h-[clamp(90px,9.6vw,120px)] w-[clamp(28px,3vw,38px)] items-center max-sm:h-[84px] max-sm:w-auto max-sm:px-0.5 justify-center text-score-slash leading-none text-kb-mute`}
          >
            /
          </span>
        ) : (
          <span
            key={`${i}-${d}`}
            aria-hidden="true"
            className={`${condensed} inline-flex h-[clamp(90px,9.6vw,120px)] w-[clamp(64px,7vw,88px)] origin-top max-sm:h-[84px] max-sm:w-[66px] max-sm:rounded-[3px] items-center justify-center rounded-[5px] text-score-tile leading-none ${i > slash ? 'bg-kb-red text-white' : 'bg-white text-kb-ink'} ${d !== was[i] ? 'motion-safe:animate-[flip-in_420ms_ease-out]' : ''}`}
          >
            {d}
          </span>
        ),
      )}
    </div>
  )
}

/**
 * The score as the live state holds it. Totals are never computed here; the
 * chase line (runs needed, balls left, required rate) and the projection use
 * only the target, the score and the innings ball limit, and appear only when
 * all are known.
 */
export function Scoreboard({ score, battingTeam, target, limits }: ScoreboardProps) {
  if (score === null) {
    return (
      <section aria-label="Score" className="flex flex-col gap-1">
        <p className={`${condensed} text-score-sm leading-none`}>No score yet</p>
        <p className="text-label text-kb-mute">The score appears once the match has started.</p>
      </section>
    )
  }

  const chasing = score.innings === 2 && target !== null
  const needed = chasing ? target - score.runs : null
  const ballsLeft = limits === null ? null : limits.maxLegalBalls - score.legalBalls
  const totalOvers = limits !== null && limits.maxLegalBalls % 6 === 0 ? limits.maxLegalBalls / 6 : null
  const projected = !chasing && limits !== null && score.legalBalls > 0 ? Math.round((score.runs * limits.maxLegalBalls) / score.legalBalls) : null

  return (
    <section aria-label="Score" className="flex flex-col gap-3">
      {battingTeam !== null && (
        <h3 className={`${condensed} flex flex-wrap items-center gap-x-3 text-card-title leading-none`}>
          {battingTeam.name}
          <abbr title={battingTeam.name} className="rounded bg-kb-line px-1.5 py-0.5 font-mono text-sm font-bold no-underline">
            {battingTeam.shortName}
          </abbr>
        </h3>
      )}
      <ScorePlates runs={score.runs} wickets={score.wickets} />

      <dl className="mt-1 flex flex-wrap gap-x-7 gap-y-2 max-sm:mt-1.5">
        <Stat label="Overs" value={formatOvers(score.legalBalls)} suffix={totalOvers === null ? undefined : `of ${totalOvers}`} />
        <Stat label="Run rate" value={score.runRate.toFixed(2)} />
        {projected !== null && <Stat label="On course for" value={String(projected)} />}
        {target !== null && <Stat label="Target" value={String(target)} />}
        {needed !== null && needed > 0 && ballsLeft !== null && ballsLeft > 0 && (
          <Stat label="Required rate" value={((needed * 6) / ballsLeft).toFixed(2)} />
        )}
      </dl>

      {needed !== null && (
        <p className="text-base font-semibold text-kb-yellow">
          {needed <= 0
            ? 'Target reached'
            : ballsLeft !== null && ballsLeft > 0
              ? `Need ${needed} ${needed === 1 ? 'run' : 'runs'} from ${ballsLeft} ${ballsLeft === 1 ? 'ball' : 'balls'}`
              : `Need ${needed} ${needed === 1 ? 'run' : 'runs'}`}
        </p>
      )}
    </section>
  )
}
