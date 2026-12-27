import { type FormEvent, useId, useState } from 'react'
import { loginHash, signupHash } from '../../../app/navigation'
import { useAuth } from '../../auth/useAuth'
import type { Match } from '../../../api/types/match'
import { ASK_MAX_CHARS, ASK_MIN_CHARS, type AskApi, type AskResult, defaultAskApi } from '../ask.api'
import { askErrorMessage, EXAMPLE_QUESTIONS } from '../askMessages'

export interface AskMatchPanelProps {
  match: Match
  /** Injectable for tests. */
  api?: AskApi
}

type AskState = { kind: 'idle' } | { kind: 'asking'; question: string } | { kind: 'answered'; question: string; result: AskResult } | { kind: 'error'; question: string; message: string }

/**
 * Ask the Match: a question box and an answer panel. Answers are phrased by
 * AI from the match's live scorecard facts, which are listed under the
 * answer; questions the data can't answer get a refusal, never a guess.
 */
export function AskMatchPanel(props: AskMatchPanelProps) {
  // A clean state per match.
  return <AskPanel key={props.match.id} {...props} />
}

function AskPanel({ match, api = defaultAskApi }: AskMatchPanelProps) {
  const id = useId()
  const { state: auth } = useAuth()
  const [question, setQuestion] = useState('')
  const [state, setState] = useState<AskState>({ kind: 'idle' })
  const trimmed = question.replace(/\s+/g, ' ').trim()
  const length = [...trimmed].length
  const asking = state.kind === 'asking'
  const canAsk = length >= ASK_MIN_CHARS && length <= ASK_MAX_CHARS && !asking

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!canAsk) return
    const asked = trimmed
    setState({ kind: 'asking', question: asked })
    try {
      const result = await api.ask(match.id, asked)
      setState({ kind: 'answered', question: asked, result })
    } catch (error) {
      setState({ kind: 'error', question: asked, message: askErrorMessage(error) })
    }
  }

  return (
    <section id="ask" aria-labelledby={`${id}-title`} className="flex scroll-mt-4 flex-col gap-3 rounded-xl border border-slate-800 bg-slate-900 p-4 sm:p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 id={`${id}-title`} className="text-base font-semibold text-slate-100">
          Ask the Match
        </h3>
        <span className="text-xs text-slate-500">AI answers from the live scorecard only</span>
      </div>

      {auth.status === 'anonymous' ? (
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-slate-300">
          <span>Log in to ask questions about this match.</span>
          <a href={loginHash('/matches')} className="rounded-md bg-emerald-500 px-3 py-1 font-semibold text-slate-950 hover:bg-emerald-400">
            Log in to ask
          </a>
          <a href={signupHash('/matches')} className="font-medium text-emerald-400 hover:text-emerald-300">
            or sign up
          </a>
        </p>
      ) : auth.status === 'unknown' ? (
        <p className="text-sm text-slate-400">Checking your sign-in…</p>
      ) : (
        <form onSubmit={(e) => void submit(e)} aria-label="Ask a question about the match" className="flex flex-col gap-2">
          <label htmlFor={`${id}-question`} className="sr-only">
            Question
          </label>
          <div className="flex items-end gap-2">
            <input
              id={`${id}-question`}
              type="text"
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder="e.g. How many runs are needed?"
              maxLength={ASK_MAX_CHARS + 50}
              aria-invalid={length > ASK_MAX_CHARS || undefined}
              aria-describedby={`${id}-count`}
              className="min-h-11 w-full min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-emerald-400"
            />
            <button
              type="submit"
              disabled={!canAsk}
              aria-busy={asking || undefined}
              className="shrink-0 rounded-lg bg-emerald-500 px-4 py-2.5 text-sm font-semibold text-slate-950 hover:bg-emerald-400 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-300 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {asking ? 'Asking…' : 'Ask'}
            </button>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap gap-1.5">
              {EXAMPLE_QUESTIONS.map((example) => (
                <button
                  key={example}
                  type="button"
                  onClick={() => setQuestion(example)}
                  className="rounded-full border border-slate-700 px-2.5 py-0.5 text-slate-300 hover:bg-slate-800"
                >
                  {example}
                </button>
              ))}
            </div>
            <span id={`${id}-count`} className={`tabular-nums ${length > ASK_MAX_CHARS ? 'text-rose-300' : 'text-slate-500'}`}>
              {length}/{ASK_MAX_CHARS}
            </span>
          </div>
        </form>
      )}

      <AnswerPanel state={state} />
    </section>
  )
}

function AnswerPanel({ state }: { state: AskState }) {
  if (state.kind === 'idle') return null
  return (
    <div aria-live="polite" className="flex flex-col gap-2 rounded-lg border border-slate-800 bg-slate-950/60 p-3 text-sm">
      <p className="text-xs text-slate-400">
        <span className="font-medium text-slate-300">You asked:</span> {state.question}
      </p>
      {state.kind === 'asking' && <p className="text-slate-400">Checking the scorecard…</p>}
      {state.kind === 'error' && (
        <p role="alert" className="text-rose-300">
          {state.message}
        </p>
      )}
      {state.kind === 'answered' &&
        (state.result.answered ? (
          <>
            <p className="text-slate-100">{state.result.answer}</p>
            {state.result.facts.length > 0 && (
              <details className="text-xs text-slate-400">
                <summary className="cursor-pointer select-none">Based on {state.result.facts.length} scorecard fact{state.result.facts.length === 1 ? '' : 's'}</summary>
                <ul aria-label="Facts used" className="mt-1.5 flex flex-col gap-0.5">
                  {state.result.facts.map((fact) => (
                    <li key={fact.key}>
                      {fact.label}: <span className="font-mono text-slate-200">{String(fact.value)}</span>
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </>
        ) : (
          <p role="status" className="text-amber-300">
            {state.result.answer}
          </p>
        ))}
    </div>
  )
}
