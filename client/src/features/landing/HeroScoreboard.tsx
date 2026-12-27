import { formatOvers } from '../../lib/format'
import { BallChip } from './BallChip'
import { ballWord, callText, fanSplit, type PreviewState, RANGES, type RangeLabel } from './previewMatch'

export interface HeroScoreboardProps {
  state: PreviewState
  /** The state one delivery earlier, to flip only the score digits that changed. */
  previous: PreviewState
  paused: boolean
  onTogglePaused: () => void
  picks: Partial<Record<number, RangeLabel>>
  onPick: (over: number, label: RangeLabel) => void
}

const condensed = 'font-display font-bold'

/** The big dark scoreboard in the hero, playing the scripted preview match. */
export function HeroScoreboard({ state, previous, paused, onTogglePaused, picks, onPick }: HeroScoreboardProps) {
  const overs = formatOvers(state.legalBalls)
  const runRate = ((state.runs * 6) / state.legalBalls).toFixed(2)
  const projected = Math.round((state.runs * 120) / state.legalBalls)
  const score = `${state.runs}/${state.wickets}`
  const was = `${previous.runs}/${previous.wickets}`
  const slash = score.indexOf('/')
  const target = state.over + 1
  const split = fanSplit(target)
  const mine = picks[target]
  const latest = state.feed[0]

  return (
    <article aria-label="Strikers v Titans, preview scoreboard" className="m-[5px] rounded-[10px] bg-kb-night text-white shadow-[0_0_0_5px_#fff]">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-kb-line px-[clamp(18px,2.4vw,32px)] py-3.5 text-base">
        <span className="inline-flex min-h-7 items-center rounded px-2.5 font-bold ring-2 ring-kb-yellow ring-inset text-kb-yellow">Preview</span>
        <span className="font-semibold">Strikers v Titans</span>
        <span className="text-kb-mute">T20, 1st innings</span>
        <button
          type="button"
          onClick={onTogglePaused}
          className="ml-auto min-h-11 cursor-pointer rounded-md border border-kb-line3 bg-transparent px-3.5 text-[15px] font-semibold text-white hover:bg-kb-night2"
        >
          {paused ? 'Resume updates' : 'Pause updates'}
        </button>
      </div>

      <div className="flex flex-wrap gap-x-[clamp(24px,3.2vw,40px)] gap-y-[30px] px-[clamp(18px,2.4vw,32px)] py-[26px]">
        <div className="flex max-w-[390px] flex-[1_1_270px] flex-col gap-3.5">
          <h3 className={`${condensed} text-[34px] leading-none`}>Strikers</h3>
          <div role="img" aria-label={`Strikers ${state.runs} for ${state.wickets}`} className="flex items-center gap-1.5 [perspective:700px]">
            {score.split('').map((d, i) =>
              d === '/' ? (
                <span key={i} className={`${condensed} inline-flex h-[clamp(84px,9vw,116px)] w-[clamp(24px,2.8vw,36px)] items-center justify-center text-[clamp(78px,8.5vw,110px)] leading-none text-kb-mute`}>
                  /
                </span>
              ) : (
                <span
                  key={`${i}-${d}`}
                  className={`${condensed} inline-flex h-[clamp(84px,9vw,116px)] w-[clamp(56px,6.3vw,80px)] origin-top items-center justify-center rounded-[5px] text-[clamp(78px,8.5vw,110px)] leading-none ${i > slash ? 'bg-kb-red text-white' : 'bg-white text-kb-ink'} ${d !== was[i] ? 'motion-safe:animate-[flip-in_420ms_ease-out]' : ''}`}
                >
                  {d}
                </span>
              ),
            )}
          </div>
          <dl className="mt-1 flex gap-[26px]">
            {[
              ['Overs', overs],
              ['Run rate', runRate],
              ['On course for', String(projected)],
            ].map(([label, value]) => (
              <div key={label}>
                <dt className="text-[15px] text-kb-mute">{label}</dt>
                <dd className={`${condensed} text-[30px] leading-[1.1]`}>{value}</dd>
              </div>
            ))}
          </dl>
        </div>

        <div className="flex flex-[1_1_270px] flex-col">
          <h4 className="text-base leading-[34px] font-medium text-kb-mute">Batting</h4>
          {state.batters.map((b) => (
            <div key={b.name} className={`flex items-baseline gap-3 border-b border-kb-line py-[11px] ${b.facing ? 'text-kb-yellow' : 'text-white'}`}>
              <span className="min-w-0 flex-1 text-lg font-semibold">
                {b.name}
                {b.facing && ' (facing)'}
              </span>
              <span className={`${condensed} text-[32px] leading-none`}>{b.runs}</span>
              <span className="w-[72px] text-right text-[15px] text-kb-mute">{b.balls} balls</span>
            </div>
          ))}
          <h4 className="mt-3.5 text-base leading-7 font-medium text-kb-mute">Bowling for Titans</h4>
          <div className="flex items-baseline gap-3 py-2">
            <span className="flex-1 text-lg font-semibold">{state.bowler.name}</span>
            <span className={`${condensed} text-[28px] leading-none`}>
              {state.bowler.wickets}/{state.bowler.runs}
            </span>
            <span className="w-[72px] text-right text-[15px] text-kb-mute">{formatOvers(state.bowler.balls).replace(/\.0$/, '')} overs</span>
          </div>
        </div>

        <div className="flex flex-[1_1_290px] flex-col gap-2">
          <h4 className={`${condensed} mb-0.5 text-[30px] leading-[34px] text-kb-yellow`}>How many off over {target}?</h4>
          {RANGES.map((r, i) => {
            const on = mine === r.label
            return (
              <button
                key={r.label}
                type="button"
                aria-pressed={on}
                onClick={() => onPick(target, r.label)}
                className={`relative flex min-h-[50px] w-full cursor-pointer items-center justify-between overflow-hidden rounded-md border-2 bg-kb-night2 px-4 text-left text-lg font-semibold text-white hover:border-kb-yellow ${on ? 'border-kb-yellow' : 'border-kb-line2'}`}
              >
                <span aria-hidden="true" className={`absolute inset-y-0 left-0 ${on ? 'bg-kb-yellow-deep' : 'bg-[#2f5342]'}`} style={{ width: split[i] }} />
                <span className="relative">{r.label} runs</span>
                <span className="relative text-base">{split[i]} of fans</span>
              </button>
            )
          })}
          <p aria-live="polite" className="mt-0.5 min-h-[46px] text-[15px] leading-[23px] text-kb-mute2">
            {callText(state, picks)}
          </p>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-x-6 gap-y-3.5 border-t border-kb-line px-[clamp(18px,2.4vw,32px)] py-[18px]">
        <span className="text-base font-semibold">Over {state.over}</span>
        <div className="flex gap-[7px]">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <BallChip key={i} ball={state.thisOver[i] ?? null} dark size="sm" />
          ))}
        </div>
        <p className="flex min-h-12 flex-[1_1_280px] items-center text-[17px] leading-6">{latest && `${ballWord(latest.ball)}. ${latest.text}`}</p>
      </div>
    </article>
  )
}
