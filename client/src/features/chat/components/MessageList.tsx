import { useLayoutEffect, useRef } from 'react'
import type { ChatMessageView } from '../../live-match/live/protocol'

export interface MessageListProps {
  messages: readonly ChatMessageView[]
  currentUserId: string | null
}

const timeFormat = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' })
const fullFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' })

/**
 * The messages, oldest first. Text is rendered as plain React text (never
 * HTML). Follows new messages only while the reader is at the bottom, so
 * scrolling up to read is never interrupted.
 */
export function MessageList({ messages, currentUserId }: MessageListProps) {
  const listRef = useRef<HTMLOListElement>(null)
  const atBottom = useRef(true)
  const lastSeq = messages.at(-1)?.seq ?? 0

  useLayoutEffect(() => {
    const list = listRef.current
    if (list !== null && atBottom.current) list.scrollTop = list.scrollHeight
  }, [lastSeq])

  return (
    <ol
      ref={listRef}
      role="log"
      aria-label="Chat messages"
      aria-live="polite"
      onScroll={(event) => {
        const el = event.currentTarget
        atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40
      }}
      className="flex max-h-80 min-h-32 flex-col gap-2 overflow-y-auto overscroll-contain pr-1 sm:max-h-96"
    >
      {messages.map((m) => {
        const own = m.user.id === currentUserId
        const date = new Date(m.createdAt)
        return (
          <li
            key={m.seq}
            data-seq={m.seq}
            aria-current={own ? 'true' : undefined}
            className={`max-w-[85%] rounded-lg border px-3 py-2 text-sm sm:max-w-[75%] ${own ? 'self-end border-emerald-800 bg-emerald-950/40' : 'self-start border-slate-800 bg-slate-950'}`}
          >
            <div className="flex items-baseline gap-2 text-xs">
              <span className={`truncate font-semibold ${own ? 'text-emerald-300' : 'text-slate-200'}`}>
                {m.user.name}
                {own && <span className="ml-1 font-normal text-emerald-400">(you)</span>}
              </span>
              <time dateTime={m.createdAt} title={fullFormat.format(date)} className="shrink-0 text-slate-500 tabular-nums">
                {timeFormat.format(date)}
              </time>
            </div>
            <p className="mt-0.5 break-words whitespace-pre-wrap text-slate-100">{m.text}</p>
          </li>
        )
      })}
    </ol>
  )
}
