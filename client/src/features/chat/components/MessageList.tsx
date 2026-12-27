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
      className="flex max-h-80 min-h-32 flex-col gap-3 overflow-y-auto overscroll-contain pr-1 sm:max-h-96"
    >
      {messages.map((m) => {
        const own = m.user.id === currentUserId
        const date = new Date(m.createdAt)
        return (
          <li
            key={m.seq}
            data-seq={m.seq}
            aria-current={own ? 'true' : undefined}
            className="flex max-w-[90%] flex-col items-start gap-[3px]"
          >
            <div className="flex items-baseline gap-2 text-sm text-kb-sub2">
              <span className="truncate font-bold text-kb-ink">
                {m.user.name}
                {own && <span className="ml-1 font-normal">(you)</span>}
              </span>
              <time dateTime={m.createdAt} title={fullFormat.format(date)} className="shrink-0 tabular-nums">
                {timeFormat.format(date)}
              </time>
            </div>
            <p className={`max-w-full rounded-[10px] px-[13px] py-[7px] text-body leading-[1.4] max-sm:rounded-[4px_12px_12px_12px] max-sm:px-3 max-sm:py-1.5 max-sm:text-secondary break-words whitespace-pre-wrap ${own ? 'bg-[#dcefe3]' : 'bg-[#edf2ee]'}`}>{m.text}</p>
          </li>
        )
      })}
    </ol>
  )
}
