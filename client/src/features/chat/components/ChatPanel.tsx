import { useEffect, useRef } from 'react'
import { loginHash, signupHash } from '../../../app/navigation'
import { useAuth } from '../../auth/useAuth'
import type { MatchExtrasProps } from '../../live-match/pages/LiveMatchPage'
import type { ChatApi } from '../chat.api'
import { useChat } from '../useChat'
import { MessageComposer } from './MessageComposer'
import { MessageList } from './MessageList'

export interface ChatPanelProps extends Pick<MatchExtrasProps, 'match' | 'snapshot' | 'subscribeChat'> {
  /** Scroll the panel into view (the #/chat destination). */
  focus?: boolean
  /** Injectable for tests. */
  api?: ChatApi
}

/**
 * Match chat: readable by everyone, sending needs an account and a LIVE
 * match. Live messages come over the match's existing WebSocket session; the
 * scoreboard never depends on this panel.
 */
export function ChatPanel(props: ChatPanelProps) {
  // A clean state per match.
  return <MatchChat key={props.match.id} {...props} />
}

function MatchChat({ match, snapshot, subscribeChat, focus = false, api }: ChatPanelProps) {
  const { state: auth } = useAuth()
  const sectionRef = useRef<HTMLElement>(null)
  const session = snapshot?.state ?? null
  const connection = session?.connection ?? null
  const { state, send, retry, sendMessage } = useChat({ matchId: match.id, connection, subscribeChat, api })
  const status = session?.live.phase === 'live' ? session.live.live.match.status : match.status
  const reconnecting = connection !== null && connection.kind !== 'live' && connection.kind !== 'idle'
  const userId = auth.status === 'authenticated' ? auth.user.id : null

  useEffect(() => {
    if (focus) sectionRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' })
  }, [focus])

  return (
    <section ref={sectionRef} id="chat" aria-labelledby="chat-title" className="flex scroll-mt-24 flex-col gap-3.5 rounded-[10px] bg-white px-[clamp(18px,2.2vw,26px)] py-[22px] text-kb-ink max-sm:rounded-xl max-sm:px-[18px] max-sm:py-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id="chat-title" className="font-display text-panel-title leading-[1.05] font-bold">
          Match chat
        </h3>
        {reconnecting && (
          <span role="status" className="rounded-full bg-kb-yellow px-2.5 py-0.5 text-sm font-semibold text-kb-ink">
            Reconnecting… new messages will catch up
          </span>
        )}
      </div>

      {state.phase === 'loading' && <p className="text-kb-sub">Loading messages…</p>}
      {state.phase === 'error' && (
        <div role="alert" className="flex flex-wrap items-center gap-3 text-kb-red-text">
          <span>The chat could not be loaded.</span>
          <button type="button" onClick={retry} className="inline-flex min-h-11 items-center rounded-md border-2 border-kb-green px-4 font-semibold text-kb-green hover:bg-kb-hover">
            Retry
          </button>
        </div>
      )}
      {state.phase === 'ready' && (
        <>
          {state.messages.length === 0 ? (
            <p className="py-6 text-center text-kb-sub">No new messages since you joined. Say hello!</p>
          ) : (
            <MessageList messages={state.messages} currentUserId={userId} />
          )}
        </>
      )}

      <div className="mt-1 border-t border-kb-rule pt-4">
        {auth.status === 'anonymous' ? (
          <p className="flex flex-wrap items-center gap-x-3 gap-y-2 text-kb-sub">
            <span>Log in to join the chat.</span>
            <a href={loginHash('/chat')} className="inline-flex min-h-11 items-center rounded-md border-2 border-kb-green px-4 font-semibold text-kb-green hover:bg-kb-hover">
              Log in to chat
            </a>
            <a href={signupHash('/chat')} className="font-semibold text-kb-green underline underline-offset-4 hover:text-kb-green-dark">
              or sign up
            </a>
          </p>
        ) : auth.status === 'unknown' ? (
          <p className="text-kb-sub">Checking your sign-in…</p>
        ) : status !== 'LIVE' ? (
          <p className="text-kb-sub">Chat opens while the match is live.</p>
        ) : (
          <MessageComposer send={send} onSend={sendMessage} />
        )}
      </div>
    </section>
  )
}
