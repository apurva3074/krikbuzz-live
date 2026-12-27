import { useEffect, useState } from 'react'
import { getBallHistory } from '../../api/matches.api'
import type { BallEvent } from '../../api/types/ball'
import type { InningsTotal, Match } from '../../api/types/match'
import { formatOvers } from '../../lib/format'
import { formatStart } from '../home/matchCardView'
import { type BattingLine, type BowlingLine, type InningsCard, ballsOfLoop, buildScorecard } from './scorecard'

export type LoadBalls = (matchId: string, signal: AbortSignal) => Promise<BallEvent[]>

const defaultLoadBalls: LoadBalls = (matchId, signal) => getBallHistory(matchId, { signal })

type BallsState = { kind: 'loading' } | { kind: 'error' } | { kind: 'ready'; cards: InningsCard[] }

function sideName(match: Match, side: 0 | 1): string {
  return match.teams[side]?.name ?? (side === 0 ? 'Team 1' : 'Team 2')
}

function score(total: { runs: number; wickets: number }): string {
  return total.wickets >= 10 ? `${total.runs}` : `${total.runs}/${total.wickets}`
}

/**
 * The top of a completed match's page, on the green hero: the teams, where
 * and when, the result, and each side's final total.
 */
export function CompletedMatchHeader({ match, aside }: { match: Match; aside?: React.ReactNode }) {
  const result = match.latestResult
  const details = [match.format, match.venue, match.startsAt ? formatStart(match.startsAt) : null].filter(Boolean).join(' · ')
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-x-10 gap-y-4">
        <div className="flex flex-col gap-2">
          <p className="inline-flex w-fit items-center rounded-full bg-white/15 px-3 py-1 text-tag font-bold tracking-wide uppercase">Result</p>
          <h2 className="font-display text-match-title leading-none font-bold">
            {match.teams.length === 2 ? `${sideName(match, 0)} v ${sideName(match, 1)}` : match.name}
          </h2>
          {details && <p className="text-label text-white/80">{details}</p>}
        </div>
        {aside}
      </div>

      {result && (
        <div className="flex flex-col gap-4 rounded-[10px] bg-kb-night/85 p-[clamp(18px,2.4vw,28px)]">
          <p className="font-display text-section-sm leading-tight font-bold text-kb-yellow">{result.summary}</p>
          {result.totals && (
            <dl className="grid gap-3 sm:grid-cols-2">
              <TotalTile name={sideName(match, 0)} total={result.totals.team1} winner={result.winnerTeamId !== null && result.winnerTeamId === match.teams[0]?.id} />
              <TotalTile name={sideName(match, 1)} total={result.totals.team2} winner={result.winnerTeamId !== null && result.winnerTeamId === match.teams[1]?.id} />
            </dl>
          )}
        </div>
      )}
    </div>
  )
}

function TotalTile({ name, total, winner }: { name: string; total: InningsTotal; winner: boolean }) {
  return (
    <div className={`flex items-baseline justify-between gap-4 rounded-md px-4 py-3 ${winner ? 'bg-white text-kb-ink' : 'bg-white/10 text-white'}`}>
      <dt className="font-display text-player leading-tight font-bold">{name}</dt>
      <dd className="flex items-baseline gap-2">
        <span className="font-display text-score-sm leading-none font-bold tabular-nums">{score(total)}</span>
        <span className={`text-label tabular-nums ${winner ? 'text-kb-sub' : 'text-white/70'}`}>({formatOvers(total.legalBalls)} ov)</span>
      </dd>
    </div>
  )
}

/** The batting and bowling card of each innings, built from the match's ball history. */
export function CompletedScorecard({ match, loadBalls = defaultLoadBalls }: { match: Match; loadBalls?: LoadBalls }) {
  const [state, setState] = useState<BallsState>({ kind: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const loopNo = match.latestResult?.loopNo

  useEffect(() => {
    // Starts as 'loading' (the component is keyed by match); a retry sets it before bumping `attempt`.
    const controller = new AbortController()
    loadBalls(match.id, controller.signal).then(
      (balls) => setState({ kind: 'ready', cards: buildScorecard(ballsOfLoop(balls, loopNo)) }),
      () => {
        if (!controller.signal.aborted) setState({ kind: 'error' })
      },
    )
    return () => controller.abort()
  }, [match.id, loopNo, loadBalls, attempt])

  return (
    <section aria-labelledby="scorecard-title" className="flex flex-col gap-6">
      <h2 id="scorecard-title" className="font-display text-section leading-none font-bold">
        Scorecard
      </h2>

      {state.kind === 'loading' && <p className="rounded-[10px] bg-white px-6 py-5 text-kb-sub">Loading the scorecard…</p>}

      {state.kind === 'error' && (
        <p role="alert" className="flex flex-wrap items-center gap-4 rounded-[10px] bg-white px-6 py-5 text-kb-sub">
          Couldn&apos;t load the scorecard.
          <button
            type="button"
            onClick={() => {
              setState({ kind: 'loading' })
              setAttempt((n) => n + 1)
            }}
            className="min-h-11 cursor-pointer rounded-md border-2 border-kb-green px-4 font-semibold text-kb-green hover:bg-kb-hover"
          >
            Try again
          </button>
        </p>
      )}

      {state.kind === 'ready' && state.cards.length === 0 && (
        <div className="rounded-[10px] border-2 border-dashed border-kb-rule bg-white px-6 py-5">
          <p className="font-bold">No ball-by-ball data</p>
          <p className="text-kb-sub">This match only has its final totals, shown above.</p>
        </div>
      )}

      {state.kind === 'ready' &&
        state.cards.map((card) => <InningsTable key={card.innings} card={card} battingSide={sideName(match, card.innings === 1 ? 0 : 1)} />)}
    </section>
  )
}

const th = 'px-3 py-2.5 text-right text-tag font-bold tracking-wide text-kb-sub uppercase first:pl-5 first:text-left last:pr-5'
const td = 'px-3 py-2.5 text-right tabular-nums first:pl-5 first:text-left last:pr-5'

function InningsTable({ card, battingSide }: { card: InningsCard; battingSide: string }) {
  const { extras, total } = card
  return (
    <article aria-label={`${battingSide} innings`} className="overflow-hidden rounded-[10px] bg-white">
      <header className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 bg-kb-ink px-5 py-3.5 text-white">
        <h3 className="font-display text-card-title leading-none font-bold">{battingSide}</h3>
        <p className="font-display text-figure leading-none font-bold tabular-nums">
          {score(total)} <span className="font-body text-label font-normal text-white/70">({formatOvers(total.legalBalls)} ov)</span>
        </p>
      </header>

      <div className="overflow-x-auto">
        <table className="w-full min-w-[520px] border-collapse text-label">
          <caption className="sr-only">{battingSide} batting</caption>
          <thead className="border-b border-kb-rule">
            <tr>
              <th scope="col" className={th}>Batter</th>
              <th scope="col" className={th}>R</th>
              <th scope="col" className={th}>B</th>
              <th scope="col" className={th}>4s</th>
              <th scope="col" className={th}>6s</th>
              <th scope="col" className={th}>SR</th>
            </tr>
          </thead>
          <tbody>
            {card.batting.map((line) => (
              <BattingRow key={line.id} line={line} />
            ))}
          </tbody>
          <tfoot className="border-t border-kb-rule">
            <tr>
              <th scope="row" className={`${td} font-semibold`}>
                Extras <span className="font-normal text-kb-sub">(w {extras.wides}, nb {extras.noBalls}, b {extras.byes}, lb {extras.legByes})</span>
              </th>
              <td className={`${td} font-semibold`} colSpan={5}>
                {extras.total}
              </td>
            </tr>
            <tr className="bg-kb-paper">
              <th scope="row" className={`${td} font-bold`}>
                Total
              </th>
              <td className={`${td} font-bold`} colSpan={5}>
                {score(total)} ({formatOvers(total.legalBalls)} ov)
              </td>
            </tr>
          </tfoot>
        </table>
      </div>

      <div className="overflow-x-auto border-t-4 border-kb-paper">
        <table className="w-full min-w-[520px] border-collapse text-label">
          <caption className="sr-only">Bowling against {battingSide}</caption>
          <thead className="border-b border-kb-rule">
            <tr>
              <th scope="col" className={th}>Bowler</th>
              <th scope="col" className={th}>O</th>
              <th scope="col" className={th}>R</th>
              <th scope="col" className={th}>W</th>
              <th scope="col" className={th}>Econ</th>
            </tr>
          </thead>
          <tbody>
            {card.bowling.map((line) => (
              <BowlingRow key={line.id} line={line} />
            ))}
          </tbody>
        </table>
      </div>
    </article>
  )
}

function BattingRow({ line }: { line: BattingLine }) {
  return (
    <tr className="border-b border-kb-rule2 last:border-b-0">
      <th scope="row" className={`${td} font-normal`}>
        <span className="block font-semibold text-kb-ink">{line.name}</span>
        <span className={`block text-tag ${line.out ? 'text-kb-sub2' : 'font-semibold text-kb-green'}`}>{line.dismissal}</span>
      </th>
      <td className={`${td} font-bold`}>{line.runs}</td>
      <td className={td}>{line.balls}</td>
      <td className={td}>{line.fours}</td>
      <td className={td}>{line.sixes}</td>
      <td className={`${td} text-kb-sub`}>{line.strikeRate === null ? '–' : line.strikeRate.toFixed(1)}</td>
    </tr>
  )
}

function BowlingRow({ line }: { line: BowlingLine }) {
  return (
    <tr className="border-b border-kb-rule2 last:border-b-0">
      <th scope="row" className={`${td} font-semibold text-kb-ink`}>
        {line.name}
      </th>
      <td className={td}>{formatOvers(line.legalBalls)}</td>
      <td className={td}>{line.runs}</td>
      <td className={`${td} font-bold`}>{line.wickets}</td>
      <td className={`${td} text-kb-sub`}>{line.economy === null ? '–' : line.economy.toFixed(2)}</td>
    </tr>
  )
}
