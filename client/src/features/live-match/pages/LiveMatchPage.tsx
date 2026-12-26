import { useState } from 'react'
import { LiveSessionPanel } from '../components/LiveSessionPanel'
import { MatchPicker } from '../components/MatchPicker'
import type { LiveSessionFactory } from '../hooks/liveSessionStore'
import { createLiveMatchSession, useLiveMatchSession } from '../hooks/useLiveMatchSession'
import { useMatches, type LoadMatches } from '../hooks/useMatches'

export interface LiveMatchPageProps {
  /** Injectable for tests; defaults to GET /api/matches. */
  loadMatches?: LoadMatches
  /** Injectable for tests; defaults to a real LiveMatchSession. */
  createSession?: LiveSessionFactory
}

/**
 * Loads the matches and follows the selected one live. Until the user picks
 * one, the first LIVE match is selected.
 */
export function LiveMatchPage({ loadMatches, createSession = createLiveMatchSession }: LiveMatchPageProps) {
  const { state, reload } = useMatches(loadMatches)
  const [chosenId, setChosenId] = useState<string | null>(null)

  const matches = state.kind === 'loaded' ? state.matches : []
  const selected = chosenId === null ? (matches.find((match) => match.status === 'LIVE') ?? null) : (matches.find((match) => match.id === chosenId) ?? null)
  const { snapshot, retry } = useLiveMatchSession(selected, createSession)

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

  return (
    <div className="grid gap-6 lg:grid-cols-[16rem_minmax(0,1fr)]">
      <MatchPicker matches={state.matches} selectedId={selected?.id ?? null} onSelect={setChosenId} />
      {selected === null ? (
        <p className="text-slate-400">Select a match to follow it live.</p>
      ) : (
        <LiveSessionPanel match={selected} snapshot={snapshot} onRetry={retry} />
      )}
    </div>
  )
}
