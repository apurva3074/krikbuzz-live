import type { ReactNode } from 'react'
import type { Match } from '../../../api/types/match'
import type { LiveSessionSnapshot } from '../hooks/liveSessionStore'
import { BattingCard, BowlingCard } from './CreaseCards'
import { canRetry, stopMessage } from './liveStatus'
import { MatchHeader } from './MatchHeader'
import { RecentDeliveries } from './RecentDeliveries'
import { Scoreboard } from './Scoreboard'

export interface LiveSessionPanelProps {
  match: Match
  snapshot: LiveSessionSnapshot | null
  onRetry: () => void
  /** AI commentary lines by ball seq, shown in the recent deliveries. */
  commentary?: ReadonlyMap<number, string>
}

function Notice({ tone, children }: { tone: 'warning' | 'muted'; children: ReactNode }) {
  return <p className={`rounded-lg border px-4 py-2 text-sm ${tone === 'warning' ? 'border-amber-900 bg-amber-950/40 text-amber-300' : 'border-slate-800 text-slate-400'}`}>{children}</p>
}

/**
 * The live scoreboard for one match: header, score, crease and recent
 * deliveries, all read from the session's live state. Before the first
 * snapshot, the match summary provides the identity (never a score).
 */
export function LiveSessionPanel({ match, snapshot, onRetry, commentary }: LiveSessionPanelProps) {
  const state = snapshot?.state ?? null
  const live = state?.live.phase === 'live' ? state.live.live : null
  const teams = live?.match.teams ?? match.teams
  const battingTeam = live?.battingTeamId == null ? null : (teams.find((team) => team.id === live.battingTeamId) ?? null)
  const stopped = state?.connection.kind === 'stopped' ? state.connection : null

  return (
    <section aria-label="Live match" className="flex min-w-0 flex-col gap-4">
      <div className="rounded-xl border border-slate-800 bg-slate-900 p-5">
        <MatchHeader
          name={live?.match.name ?? match.name}
          status={live?.match.status ?? match.status}
          teams={teams}
          innings={live?.score?.innings ?? null}
          battingTeamId={live?.battingTeamId ?? null}
          sessionState={state}
        />
      </div>

      {stopped !== null && (
        <div role="alert" className="flex flex-wrap items-center gap-3 rounded-lg border border-rose-900 bg-rose-950/40 px-4 py-3 text-sm text-rose-300">
          <span>{stopMessage(stopped.reason)}</span>
          {canRetry(stopped) && (
            <button
              type="button"
              onClick={onRetry}
              className="rounded-md border border-rose-700 px-3 py-1 font-medium text-rose-200 hover:bg-rose-900/50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-rose-400"
            >
              Retry
            </button>
          )}
        </div>
      )}
      {state !== null && state.live.phase === 'hydration-failed' && (
        <p role="alert" className="rounded-lg border border-rose-900 px-4 py-3 text-sm text-rose-300">
          The match state could not be loaded: {state.live.error.message}
        </p>
      )}
      {live !== null && live.sync.kind === 'gap' && <Notice tone="warning">Catching up on missed deliveries…</Notice>}
      {state?.history.kind === 'failed' && <Notice tone="muted">Recent deliveries could not be loaded.</Notice>}

      {live === null ? (
        stopped === null && <p className="px-1 text-slate-400">Waiting for the live snapshot…</p>
      ) : (
        <>
          <Scoreboard score={live.score} battingTeam={battingTeam} target={live.target} limits={live.limits} />
          <div className="grid gap-4 md:grid-cols-2">
            <BattingCard crease={live.crease} names={live.playerNames} />
            <BowlingCard crease={live.crease} names={live.playerNames} />
          </div>
          <RecentDeliveries balls={live.recentBalls} commentary={commentary} />
        </>
      )}
    </section>
  )
}
