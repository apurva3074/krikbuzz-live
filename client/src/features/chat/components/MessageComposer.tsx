import { type FormEvent, type KeyboardEvent, useId, useState } from 'react'
import { CHAT_MAX_CHARS, CHAT_MAX_LINE_BREAKS } from '../chat.api'
import type { SendState } from '../useChat'

export interface MessageComposerProps {
  send: SendState
  /** Resolves true once the message was accepted. */
  onSend: (text: string) => Promise<boolean>
}

/** Enter sends, Shift+Enter adds a line. The same limits as the server, shown before sending. */
export function MessageComposer({ send, onSend }: MessageComposerProps) {
  const id = useId()
  const [text, setText] = useState('')
  const trimmed = text.replace(/\r\n?/g, '\n').trim()
  const length = [...trimmed].length
  const lineBreaks = trimmed.match(/\n/g)?.length ?? 0
  const sending = send.kind === 'sending'
  const tooLong = length > CHAT_MAX_CHARS
  const tooManyLines = lineBreaks > CHAT_MAX_LINE_BREAKS
  const canSend = length > 0 && !tooLong && !tooManyLines && !sending

  async function submit(event?: FormEvent) {
    event?.preventDefault()
    if (!canSend) return
    if (await onSend(trimmed)) setText('')
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      void submit()
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)} aria-label="Send a chat message" className="flex flex-col gap-2">
      <label htmlFor={id} className="sr-only">
        Message
      </label>
      <div className="flex items-end gap-2">
        <textarea
          id={id}
          rows={2}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder="Say something about the match…"
          aria-invalid={tooLong || tooManyLines || undefined}
          aria-describedby={`${id}-count`}
          className="min-h-11 w-full min-w-0 flex-1 resize-none rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-emerald-400"
        />
        <button
          type="submit"
          disabled={!canSend}
          aria-busy={sending || undefined}
          className="shrink-0 rounded-lg bg-emerald-500 px-4 py-2.5 text-sm font-semibold text-slate-950 hover:bg-emerald-400 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-300 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {sending ? 'Sending…' : 'Send'}
        </button>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <span role={send.kind === 'error' ? 'alert' : undefined} className="text-rose-300">
          {send.kind === 'error' ? send.message : tooManyLines ? `At most ${CHAT_MAX_LINE_BREAKS} line breaks.` : ''}
        </span>
        <span id={`${id}-count`} className={`tabular-nums ${tooLong ? 'text-rose-300' : 'text-slate-500'}`}>
          {length}/{CHAT_MAX_CHARS}
        </span>
      </div>
    </form>
  )
}
