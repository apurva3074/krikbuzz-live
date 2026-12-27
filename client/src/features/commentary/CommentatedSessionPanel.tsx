import type { LiveSessionPanelProps } from '../live-match/components/LiveSessionPanel'
import { LiveSessionPanel } from '../live-match/components/LiveSessionPanel'
import type { CommentaryListener } from '../live-match/hooks/liveSessionStore'
import type { CommentaryApi } from './commentary.api'
import { useCommentary } from './useCommentary'

export interface CommentatedSessionPanelProps extends Omit<LiveSessionPanelProps, 'commentary'> {
  subscribeCommentary: (listener: CommentaryListener) => () => void
  /** Injectable for tests. */
  commentaryApi?: CommentaryApi
}

/** The live session panel with AI commentary in its ball-by-ball feed. Mount it with a key of the match id. */
export function CommentatedSessionPanel({ subscribeCommentary, commentaryApi, ...panel }: CommentatedSessionPanelProps) {
  const state = panel.snapshot?.state ?? null
  const live = state?.live.phase === 'live' ? state.live.live : null
  const commentary = useCommentary({
    matchId: panel.match.id,
    connection: state?.connection ?? null,
    latestSeq: live?.recentBalls.at(-1)?.seq ?? null,
    subscribeCommentary,
    api: commentaryApi,
  })
  return <LiveSessionPanel {...panel} commentary={commentary} />
}
