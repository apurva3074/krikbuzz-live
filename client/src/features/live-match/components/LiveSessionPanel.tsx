import type { ReactNode } from 'react'
import type { Match } from '../../../api/types/match'
import type { LiveSessionSnapshot } from '../hooks/liveSessionStore'
import { BattingCard, BowlingCard } from './CreaseCards'
import { canRetry, stopMessage } from './liveStatus'
import { MatchHeader } from './MatchHeader'
import { Scoreboard } from './Scoreboard'
import { ThisOver } from './ThisOver'

export interface LiveSessionPanelProps {
  match: Match
  snapshot: LiveSessionSnapshot | null
  onRetry: () => void
  /** Beside the match title (the page puts "All matches" here). */
  headerAside?: ReactNode
}

function Notice({ tone, children }: { tone: 'warning' | 'muted'; children: ReactNode }) {
  return <p className={`rounded-md px-4 py-2 text-label ${tone === 'warning' ? 'bg-kb-yellow text-kb-ink' : 'bg-kb-night/60 text-white'}`}>{children}</p>
}

const pad = 'px-[clamp(18px,2.4vw,28px)] max-sm:px-[18px]'

/**
 * The followed match at the top of the Match Centre (V2): its title and
 * status, then the dark scoreboard with the score, the crease and this over,
 * all read from the session's live state. Before the first snapshot, the
 * match summary provides the identity (never a score).
 */
export function LiveSessionPanel({ match, snapshot, onRetry, headerAside }: LiveSessionPanelProps) {
  const state = snapshot?.state ?? null
  const live = state?.live.phase === 'live' ? state.live.live : null
  const teams = live?.match.teams ?? match.teams
  const battingTeam = live?.battingTeamId == null ? null : (teams.find((team) => team.id === live.battingTeamId) ?? null)
  const stopped = state?.connection.kind === 'stopped' ? state.connection : null

  return (
    <section aria-label="Live match" className="flex min-w-0 flex-col gap-6 max-sm:gap-5">
      <MatchHeader
        name={live?.match.name ?? match.name}
        status={live?.match.status ?? match.status}
        teams={teams}
        innings={live?.score?.innings ?? null}
        battingTeamId={live?.battingTeamId ?? null}
        sessionState={state}
        aside={headerAside}
      />

      {stopped !== null && (
        <div role="alert" className="flex flex-wrap items-center gap-3 rounded-md bg-kb-red px-4 py-3 text-label text-white">
          <span>{stopMessage(stopped.reason)}</span>
          {canRetry(stopped) && (
            <button
              type="button"
              onClick={onRetry}
              className="min-h-11 rounded-md border-2 border-white px-3.5 font-semibold text-white hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-kb-yellow"
            >
              Retry
            </button>
          )}
        </div>
      )}
      {state !== null && state.live.phase === 'hydration-failed' && (
        <p role="alert" className="rounded-md bg-kb-red px-4 py-3 text-label text-white">
          The match state could not be loaded: {state.live.error.message}
        </p>
      )}
      {live !== null && live.sync.kind === 'gap' && <Notice tone="warning">Catching up on missed deliveries…</Notice>}
      {state?.history.kind === 'failed' && <Notice tone="muted">Recent deliveries could not be loaded.</Notice>}

      <article aria-label="Live scoreboard" className="m-[5px] min-w-0 rounded-[10px] bg-kb-night text-white shadow-[0_0_0_5px_#fff] max-sm:m-0 max-sm:rounded-[14px] max-sm:border-[3px] max-sm:border-white max-sm:shadow-none">
        {live === null ? (
          <p className={`${pad} py-6 text-kb-mute`}>{stopped === null ? 'Waiting for the live snapshot…' : 'The live score is unavailable.'}</p>
        ) : (
          <div className={`flex flex-wrap gap-x-[clamp(28px,5vw,64px)] gap-y-[26px] ${pad} py-6 max-sm:gap-y-6 max-sm:py-5`}>
            <div className="min-w-0 flex-[1_1_280px]">
              <Scoreboard score={live.score} battingTeam={battingTeam} target={live.target} limits={live.limits} />
            </div>
            {/* Phones: batting and bowling side by side under a rule, this over across both. */}
            <div className="flex min-w-0 flex-[1_1_280px] flex-col max-sm:grid max-sm:grid-cols-2 max-sm:gap-4 max-sm:border-t max-sm:border-white/15 max-sm:pt-[18px]">
              <BattingCard crease={live.crease} names={live.playerNames} />
              <div className="mt-3.5 max-sm:mt-0">
                <BowlingCard crease={live.crease} names={live.playerNames} />
              </div>
              <div className="max-sm:col-span-2">
                <ThisOver balls={live.recentBalls} />
              </div>
            </div>
          </div>
        )}
      </article>
    </section>
  )
}
