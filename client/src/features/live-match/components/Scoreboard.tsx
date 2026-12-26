import type { Team } from '../../../api/types/match'
import { formatOvers } from '../../../lib/format'
import type { InningsLimits, LiveScore } from '../state/liveMatch.types'

export interface ScoreboardProps {
  score: LiveScore | null
  battingTeam: Team | null
  target: number | null
  limits: InningsLimits | null
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col">
      <dt className="text-xs font-medium tracking-wide text-slate-400 uppercase">{label}</dt>
      <dd className="text-lg font-semibold text-slate-100 tabular-nums">{value}</dd>
    </div>
  )
}

/**
 * The score as the live state holds it. Totals are never computed here; the
 * chase line (runs needed, balls left, required rate) uses only the target,
 * the score and the innings ball limit, and appears only when all are known.
 */
export function Scoreboard({ score, battingTeam, target, limits }: ScoreboardProps) {
  if (score === null) {
    return (
      <section aria-label="Score" className="rounded-xl border border-slate-800 bg-slate-900/60 p-5">
        <p className="text-lg font-medium text-slate-200">No score yet</p>
        <p className="text-sm text-slate-400">The score appears once the match has started.</p>
      </section>
    )
  }

  const chasing = score.innings === 2 && target !== null
  const needed = chasing ? target - score.runs : null
  const ballsLeft = limits === null ? null : limits.maxLegalBalls - score.legalBalls
  const totalOvers = limits !== null && limits.maxLegalBalls % 6 === 0 ? limits.maxLegalBalls / 6 : null

  return (
    <section aria-label="Score" className="rounded-xl border border-slate-800 bg-slate-900/60 p-5">
      <div className="flex flex-wrap items-end gap-x-4 gap-y-1">
        {battingTeam !== null && <span className="pb-1 font-mono text-lg font-bold text-slate-300 sm:text-xl">{battingTeam.shortName}</span>}
        <p className="text-5xl leading-none font-bold tracking-tight text-white tabular-nums sm:text-6xl">
          {score.runs}/{score.wickets}
        </p>
        <p className="pb-1 text-slate-400 tabular-nums">
          ({formatOvers(score.legalBalls)}
          {totalOvers !== null && <> of {totalOvers}</>} overs)
        </p>
      </div>

      <dl className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-4">
        <Stat label="Overs" value={formatOvers(score.legalBalls)} />
        <Stat label="Run rate" value={score.runRate.toFixed(2)} />
        {target !== null && <Stat label="Target" value={String(target)} />}
        {needed !== null && needed > 0 && ballsLeft !== null && ballsLeft > 0 && (
          <Stat label="Required rate" value={((needed * 6) / ballsLeft).toFixed(2)} />
        )}
      </dl>

      {needed !== null && (
        <p className="mt-3 text-sm font-medium text-emerald-300">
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
