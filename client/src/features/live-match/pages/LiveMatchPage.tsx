import { type ReactNode, useState } from 'react'
import type { Match } from '../../../api/types/match'
import { CommentatedSessionPanel } from '../../commentary/CommentatedSessionPanel'
import { MatchPicker } from '../components/MatchPicker'
import type { ChatListener, LeaderboardListener, LiveSessionFactory, LiveSessionSnapshot } from '../hooks/liveSessionStore'
import { createLiveMatchSession, useLiveMatchSession } from '../hooks/useLiveMatchSession'
import { useMatches, type LoadMatches } from '../hooks/useMatches'

export interface LiveMatchPageProps {
  /** Injectable for tests; defaults to GET /api/matches. */
  loadMatches?: LoadMatches
  /** Injectable for tests; defaults to a real LiveMatchSession. */
  createSession?: LiveSessionFactory
  /**
   * Extra content for the selected match, below its scoreboard (the app
   * renders predictions here). It reads the same session snapshot: no second
   * session or socket, and the scoreboard never depends on it.
   */
  renderMatchExtras?: (props: MatchExtrasProps) => ReactNode
  /**
   * The match named by the route (`#/matches/<id>`), selected whenever it
   * changes. Null keeps the current selection (the first LIVE match until
   * the user picks one).
   */
  matchId?: string | null
  /** Called when the user picks a match in the list (the app moves the route to it). */
  onSelectMatch?: (matchId: string) => void
}

export interface MatchExtrasProps {
  match: Match
  snapshot: LiveSessionSnapshot | null
  subscribeLeaderboard: (listener: LeaderboardListener) => () => void
  subscribeChat: (listener: ChatListener) => () => void
}

/**
 * Loads the matches and follows the selected one live. Until the user (or
 * the route) picks one, the first LIVE match is selected.
 */
export function LiveMatchPage({ loadMatches, createSession = createLiveMatchSession, renderMatchExtras, matchId = null, onSelectMatch }: LiveMatchPageProps) {
  const { state, reload } = useMatches(loadMatches)
  const [chosenId, setChosenId] = useState<string | null>(matchId)
  const [routeMatchId, setRouteMatchId] = useState<string | null>(matchId)
  // A new match in the route selects it; leaving for a section (no id) keeps the selection.
  if (matchId !== routeMatchId) {
    setRouteMatchId(matchId)
    if (matchId !== null) setChosenId(matchId)
  }
  const select = (id: string) => {
    setChosenId(id)
    onSelectMatch?.(id)
  }

  const matches = state.kind === 'loaded' ? state.matches : []
  const selected = chosenId === null ? (matches.find((match) => match.status === 'LIVE') ?? null) : (matches.find((match) => match.id === chosenId) ?? null)
  const { snapshot, retry, subscribeLeaderboard, subscribeChat, subscribeCommentary } = useLiveMatchSession(selected, createSession)

  if (state.kind === 'loading') return <p className="text-slate-400">Loading matches…</p>

  if (state.kind === 'error') {
    return (
      <div role="alert" className="flex flex-wrap items-center gap-3 text-rose-300">
        <span>The matches could not be loaded{state.error instanceof Error ? `: ${state.error.message}` : '.'}</span>
        <button type="button" onClick={reload} className="rounded-md border border-rose-700 px-3 py-1 font-medium hover:bg-rose-950">
          Try again
        </button>
      </div>
    )
  }

  if (state.matches.length === 0) return <p className="text-slate-400">No matches are available.</p>

  if (chosenId !== null && selected === null) {
    return (
      <div role="alert" className="flex flex-wrap items-center gap-3 text-slate-300">
        <span>That match could not be found.</span>
        <button type="button" onClick={() => setChosenId(null)} className="rounded-md border border-slate-700 px-3 py-1 font-medium hover:bg-slate-800">
          Show the live match
        </button>
      </div>
    )
  }

  return (
    <div className="grid gap-6 lg:grid-cols-[16rem_minmax(0,1fr)]">
      <MatchPicker matches={state.matches} selectedId={selected?.id ?? null} onSelect={select} />
      {selected === null ? (
        <p className="text-slate-400">Select a match to follow it live.</p>
      ) : (
        <div className="flex min-w-0 flex-col gap-6">
          <CommentatedSessionPanel key={selected.id} match={selected} snapshot={snapshot} onRetry={retry} subscribeCommentary={subscribeCommentary} />
          {renderMatchExtras?.({ match: selected, snapshot, subscribeLeaderboard, subscribeChat })}
        </div>
      )}
    </div>
  )
}
