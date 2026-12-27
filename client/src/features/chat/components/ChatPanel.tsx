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
  const { state, older, send, retry, loadOlder, sendMessage } = useChat({ matchId: match.id, connection, subscribeChat, api })
  const status = session?.live.phase === 'live' ? session.live.live.match.status : match.status
  const reconnecting = connection !== null && connection.kind !== 'live' && connection.kind !== 'idle'
  const userId = auth.status === 'authenticated' ? auth.user.id : null

  useEffect(() => {
    if (focus) sectionRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' })
  }, [focus])

  return (
    <section ref={sectionRef} id="chat" aria-labelledby="chat-title" className="flex scroll-mt-4 flex-col gap-3 rounded-xl border border-slate-800 bg-slate-900 p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id="chat-title" className="text-base font-semibold text-slate-100">
          Match chat
        </h3>
        {reconnecting && (
          <span role="status" className="rounded-full border border-amber-800 bg-amber-950 px-2.5 py-0.5 text-xs font-medium text-amber-300">
            Reconnecting… new messages will catch up
          </span>
        )}
      </div>

      {state.phase === 'loading' && <p className="text-sm text-slate-400">Loading messages…</p>}
      {state.phase === 'error' && (
        <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-rose-300">
          <span>The chat could not be loaded.</span>
          <button type="button" onClick={retry} className="rounded-md border border-rose-700 px-3 py-1 font-medium hover:bg-rose-950">
            Retry
          </button>
        </div>
      )}
      {state.phase === 'ready' && (
        <>
          {state.hasOlder && (
            <button
              type="button"
              onClick={loadOlder}
              disabled={older.loading}
              className="self-center rounded-md px-3 py-1 text-xs font-medium text-slate-300 hover:bg-slate-800 disabled:opacity-60"
            >
              {older.loading ? 'Loading…' : 'Load earlier messages'}
            </button>
          )}
          {older.error !== null && <p className="text-center text-xs text-rose-300">Earlier messages could not be loaded.</p>}
          {state.messages.length === 0 ? (
            <p className="py-6 text-center text-sm text-slate-400">No messages yet. Start the conversation!</p>
          ) : (
            <MessageList messages={state.messages} currentUserId={userId} />
          )}
        </>
      )}

      <div className="border-t border-slate-800 pt-3">
        {auth.status === 'anonymous' ? (
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-slate-300">
            <span>Log in to join the chat.</span>
            <a href={loginHash('/chat')} className="rounded-md bg-emerald-500 px-3 py-1 font-semibold text-slate-950 hover:bg-emerald-400">
              Log in to chat
            </a>
            <a href={signupHash('/chat')} className="font-medium text-emerald-400 hover:text-emerald-300">
              or sign up
            </a>
          </p>
        ) : auth.status === 'unknown' ? (
          <p className="text-sm text-slate-400">Checking your sign-in…</p>
        ) : status !== 'LIVE' ? (
          <p className="text-sm text-slate-400">Chat opens while the match is live.</p>
        ) : (
          <MessageComposer send={send} onSend={sendMessage} />
        )}
      </div>
    </section>
  )
}
