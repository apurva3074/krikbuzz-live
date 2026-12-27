import { type ReactNode, useState } from 'react'
import type { Match } from '../../../api/types/match'
import { useCommentary } from '../../commentary/useCommentary'
import { CompletedMatchHeader, CompletedScorecard, type LoadBalls } from '../../scorecard/CompletedMatch'
import { DeliveryFeed } from '../components/DeliveryFeed'
import { LiveSessionPanel } from '../components/LiveSessionPanel'
import { MatchPicker, type MatchTab } from '../components/MatchPicker'
import { OverRunsChart } from '../components/OverRunsChart'
import type { ChatListener, CommentaryListener, LeaderboardListener, LiveSessionFactory, LiveSessionSnapshot } from '../hooks/liveSessionStore'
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
  /** The match chat, in the "Every delivery" section (same snapshot, no second session). */
  renderMatchChat?: (props: MatchExtrasProps) => ReactNode
  /** More for the match beside the chat, under the runs chart (the app renders Ask the Match here). */
  renderMatchAside?: (props: MatchExtrasProps) => ReactNode
  /** The hero's title and intro, above the scoreboard. */
  heading?: ReactNode
  /**
   * The match named by the route (`#/matches/<id>`), selected whenever it
   * changes. Null keeps the current selection (the first LIVE match until
   * the user picks one).
   */
  matchId?: string | null
  /** Called when the user picks a match in the list (the app moves the route to it). */
  onSelectMatch?: (matchId: string) => void
  /** Injectable for tests: a completed match's ball history, for its scorecard. */
  loadBalls?: LoadBalls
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
export function LiveMatchPage({
  loadMatches,
  createSession = createLiveMatchSession,
  renderMatchExtras,
  renderMatchChat,
  renderMatchAside,
  heading,
  matchId = null,
  onSelectMatch,
  loadBalls,
}: LiveMatchPageProps) {
  const { state, reload } = useMatches(loadMatches)
  const [chosenId, setChosenId] = useState<string | null>(matchId)
  const [routeMatchId, setRouteMatchId] = useState<string | null>(matchId)
  // Kept here so the list's tab survives switching matches (the match page remounts per match).
  const [tab, setTab] = useState<MatchTab>('All')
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
  // A completed match has nothing to follow live: its page is the scorecard, with no socket.
  const completed = selected?.status === 'COMPLETED' ? selected : null
  const { snapshot, retry, subscribeLeaderboard, subscribeChat, subscribeCommentary } = useLiveMatchSession(completed ? null : selected, createSession)

  const showList = () => document.getElementById('match-list')?.scrollIntoView?.({ behavior: 'smooth', block: 'start' })
  const hasMatches = matches.length > 0

  const allMatches = hasMatches && (
    <button
      type="button"
      onClick={showList}
      className="inline-flex min-h-12 cursor-pointer items-center justify-center rounded-md bg-kb-yellow px-5 text-body font-bold text-kb-ink hover:bg-kb-yellow-hover max-sm:min-h-11 max-sm:rounded-lg max-sm:px-[18px] max-sm:text-secondary"
    >
      All matches
    </button>
  )
  const top = (
    <div className="flex flex-wrap items-end gap-x-14 gap-y-6">
      <div className="flex-[1_1_300px]">{heading}</div>
      {allMatches}
    </div>
  )
  const list = hasMatches && (
    <section id="match-list" aria-labelledby="match-list-title" className="scroll-mt-24 pt-[clamp(20px,3vw,40px)] pb-[clamp(52px,6.5vw,84px)] max-sm:pt-12 max-sm:pb-14">
      <div className={wrap}>
        <MatchPicker matches={matches} selectedId={selected?.id ?? null} onSelect={select} tab={tab} onTabChange={setTab} />
      </div>
    </section>
  )

  if (completed !== null) {
    return (
      <div className={page}>
        <Hero>
          <CompletedMatchHeader match={completed} aside={allMatches} />
        </Hero>
        <div className={`${wrap} pt-[clamp(32px,4vw,52px)] pb-[clamp(44px,5vw,64px)]`}>
          <CompletedScorecard key={completed.id} match={completed} loadBalls={loadBalls} />
        </div>
        {list}
      </div>
    )
  }

  if (selected !== null) {
    return (
      <FollowedMatch
        key={selected.id}
        allMatches={allMatches}
        list={list}
        extras={{ match: selected, snapshot, subscribeLeaderboard, subscribeChat }}
        onRetry={retry}
        subscribeCommentary={subscribeCommentary}
        renderMatchExtras={renderMatchExtras}
        renderMatchChat={renderMatchChat}
        renderMatchAside={renderMatchAside}
      />
    )
  }

  let message: ReactNode
  if (state.kind === 'loading') message = <p className="text-lg">Loading matches…</p>
  else if (state.kind === 'error') {
    message = (
      <div role="alert" className="flex flex-wrap items-center gap-3 text-lg">
        <span>The matches could not be loaded{state.error instanceof Error ? `: ${state.error.message}` : '.'}</span>
        <button type="button" onClick={reload} className={heroButton}>
          Try again
        </button>
      </div>
    )
  } else if (state.matches.length === 0) message = <p className="text-lg">No matches are available.</p>
  else if (chosenId !== null) {
    message = (
      <div role="alert" className="flex flex-wrap items-center gap-3 text-lg">
        <span>That match could not be found.</span>
        <button type="button" onClick={() => setChosenId(null)} className={heroButton}>
          Show the live match
        </button>
      </div>
    )
  } else message = <p className="text-lg">Select a match to follow it live.</p>

  return (
    <div className={page}>
      <Hero>
        {top}
        {message}
      </Hero>
      {list}
    </div>
  )
}

const wrap = 'mx-auto w-full max-w-[1440px] px-[clamp(16px,2.5vw,32px)]'
const page = 'bg-kb-paper font-body text-body leading-normal text-kb-ink'
const heroButton = 'min-h-11 cursor-pointer rounded-md border-2 border-white px-4 font-semibold text-white hover:bg-white/10'

/** The green striped hero of the Match design. */
function Hero({ children }: { children: ReactNode }) {
  return (
    <section
      aria-label="Match Centre"
      className="bg-[repeating-linear-gradient(90deg,var(--color-kb-field)_0_80px,var(--color-kb-field2)_80px_160px)] pt-[calc(clamp(28px,3.4vw,44px)+80px)] pb-[clamp(36px,4vw,52px)] max-sm:bg-[repeating-linear-gradient(90deg,var(--color-kb-field)_0_64px,var(--color-kb-field2)_64px_128px)] max-sm:pt-24 max-sm:pb-9"
    >
      <div className={`${wrap} flex flex-col gap-6 text-white max-sm:gap-4`}>{children}</div>
    </section>
  )
}

interface FollowedMatchProps extends Pick<LiveMatchPageProps, 'renderMatchExtras' | 'renderMatchChat' | 'renderMatchAside'> {
  allMatches: ReactNode
  list: ReactNode
  extras: MatchExtrasProps
  onRetry: () => void
  subscribeCommentary: (listener: CommentaryListener) => () => void
}

/**
 * The page for the followed match (Match Centre V2). Mounted with a key of
 * the match id, so its commentary (loaded once, shown ball by ball) starts
 * clean for every match.
 */
function FollowedMatch({ allMatches, list, extras, onRetry, subscribeCommentary, renderMatchExtras, renderMatchChat, renderMatchAside }: FollowedMatchProps) {
  const { match, snapshot } = extras
  const state = snapshot?.state ?? null
  const live = state?.live.phase === 'live' ? state.live.live : null
  const commentary = useCommentary({
    matchId: match.id,
    connection: state?.connection ?? null,
    latestSeq: live?.recentBalls.at(-1)?.seq ?? null,
    subscribeCommentary,
  })
  const totalOvers = live?.limits != null && live.limits.maxLegalBalls % 6 === 0 ? live.limits.maxLegalBalls / 6 : null

  return (
    <div className={page}>
      <Hero>
        <LiveSessionPanel match={match} snapshot={snapshot} onRetry={onRetry} headerAside={allMatches} />
        {renderMatchExtras?.(extras)}
      </Hero>

      <div className={`${wrap} flex flex-col gap-6 pt-[clamp(32px,4vw,52px)] pb-[clamp(44px,5vw,64px)] max-sm:gap-4 max-sm:pt-7`}>
        <div className="flex flex-wrap items-start gap-6 max-sm:gap-4">
          <div className="min-w-0 flex-[1.5_1_340px]">
            <DeliveryFeed balls={live?.recentBalls ?? []} commentary={commentary} />
          </div>
          <div className="flex min-w-0 flex-[1_1_300px] flex-col gap-6 max-sm:gap-4">
            <OverRunsChart balls={live?.recentBalls ?? []} totalOvers={totalOvers} />
            {renderMatchChat?.(extras)}
          </div>
        </div>
        {renderMatchAside?.(extras)}
      </div>

      {list}
    </div>
  )
}
