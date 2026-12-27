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

type Exchange =
  | { id: number; question: string; kind: 'asking' }
  | { id: number; question: string; kind: 'answered'; result: AskResult }
  | { id: number; question: string; kind: 'error'; message: string }

/** Only the latest question and its answer stay on screen: a new question replaces the previous one. */
const MAX_EXCHANGES = 1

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
  const [exchanges, setExchanges] = useState<Exchange[]>([])
  const trimmed = question.replace(/\s+/g, ' ').trim()
  const length = [...trimmed].length
  const asking = exchanges.some((e) => e.kind === 'asking')
  const canAsk = length >= ASK_MIN_CHARS && length <= ASK_MAX_CHARS && !asking

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!canAsk) return
    const asked = trimmed
    const exchangeId = Date.now()
    const settle = (next: Exchange) => setExchanges((all) => all.map((e) => (e.id === exchangeId ? next : e)))
    setExchanges((all) => [...all, { id: exchangeId, question: asked, kind: 'asking' as const }].slice(-MAX_EXCHANGES))
    setQuestion('')
    try {
      const result = await api.ask(match.id, asked)
      settle({ id: exchangeId, question: asked, kind: 'answered', result })
    } catch (error) {
      settle({ id: exchangeId, question: asked, kind: 'error', message: askErrorMessage(error) })
    }
  }

  const chip = 'inline-flex min-h-11 items-center rounded-full bg-white px-[18px] py-2 text-left text-label leading-tight font-semibold text-kb-ink hover:bg-[#eaf1ec]'
  return (
    <section
      id="ask"
      aria-labelledby={`${id}-title`}
      className="grid scroll-mt-24 gap-x-[clamp(28px,5vw,64px)] gap-y-8 rounded-[10px] bg-kb-green px-[clamp(20px,3.4vw,44px)] py-[clamp(24px,3.4vw,44px)] text-white max-sm:gap-y-5 max-sm:rounded-xl max-sm:px-[18px] max-sm:py-6 md:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)]"
    >
      <div className="flex min-w-0 flex-col items-start gap-4">
        <h2 id={`${id}-title`} className="font-display text-ask-title leading-[0.95] font-bold">
          Ask the Match
        </h2>
        <p className="max-w-[34ch] text-label leading-relaxed text-[#ddede3]">AI answers, using only this match&rsquo;s scorecard. If it isn&rsquo;t there, it says so.</p>
        {auth.status === 'anonymous' ? (
          <p className="flex flex-wrap items-center gap-x-3.5 gap-y-2.5 text-label">
            <span className="sr-only">Log in to ask questions about this match.</span>
            <a
              href={loginHash('/matches')}
              className="inline-flex min-h-11 items-center rounded-md bg-kb-yellow px-5 text-label font-bold text-kb-ink hover:bg-kb-yellow-hover"
            >
              Log in to ask
            </a>
            <span>
              or{' '}
              <a href={signupHash('/matches')} className="font-bold text-white underline underline-offset-4">
                sign up
              </a>
            </span>
          </p>
        ) : auth.status === 'unknown' ? (
          <p className="text-label text-[#ddede3]">Checking your sign-in…</p>
        ) : (
          <form onSubmit={(e) => void submit(e)} aria-label="Ask a question about the match" className="flex w-full flex-col gap-2">
            <label htmlFor={`${id}-question`} className="text-label font-semibold">
              Your question
            </label>
            <div className="flex items-stretch gap-2">
              <input
                id={`${id}-question`}
                type="text"
                aria-label="Question"
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                placeholder="e.g. How many runs are needed?"
                maxLength={ASK_MAX_CHARS + 50}
                aria-invalid={length > ASK_MAX_CHARS || undefined}
                aria-describedby={`${id}-count`}
                className="min-h-11 w-full min-w-0 flex-1 rounded-md border-2 border-transparent bg-white px-3.5 text-label text-kb-ink placeholder:text-kb-sub2/70 focus-visible:border-kb-yellow focus-visible:outline-none"
              />
              <button
                type="submit"
                disabled={!canAsk}
                aria-busy={asking || undefined}
                className="min-h-11 shrink-0 cursor-pointer rounded-md bg-kb-yellow px-5 text-label font-bold text-kb-ink hover:bg-kb-yellow-hover disabled:cursor-not-allowed disabled:opacity-60"
              >
                {asking ? 'Asking…' : 'Ask'}
              </button>
            </div>
            <span id={`${id}-count`} className={`self-end text-tag tabular-nums ${length > ASK_MAX_CHARS ? 'text-kb-yellow' : 'text-[#ddede3]/80'}`}>
              {length}/{ASK_MAX_CHARS}
            </span>
          </form>
        )}
      </div>

      <div className="flex min-w-0 flex-col gap-6">
        {exchanges.length > 0 && (
          <ol aria-live="polite" aria-label="Questions and answers" className="flex flex-col gap-6">
            {exchanges.map((exchange) => (
              <li key={exchange.id} className="flex flex-col gap-2.5">
                <h3 className="font-display text-callout leading-tight font-bold">{exchange.question}</h3>
                <Answer exchange={exchange} />
              </li>
            ))}
          </ol>
        )}

        <div>
          <h3 className="mb-2.5 text-label font-semibold">Try asking</h3>
          <div className="flex flex-wrap gap-2">
            {EXAMPLE_QUESTIONS.map((example) =>
              auth.status === 'authenticated' ? (
                <button key={example} type="button" onClick={() => setQuestion(example)} className={`${chip} cursor-pointer`}>
                  {example}
                </button>
              ) : (
                <a key={example} href={loginHash('/matches')} className={`${chip} no-underline`}>
                  {example}
                </a>
              ),
            )}
          </div>
        </div>
      </div>
    </section>
  )
}

const answerBox = 'rounded-md bg-white px-4 py-3 text-label leading-relaxed text-kb-ink'

function Answer({ exchange }: { exchange: Exchange }) {
  if (exchange.kind === 'asking') return <p className={`${answerBox} text-kb-sub`}>Checking the scorecard…</p>
  if (exchange.kind === 'error') {
    return (
      <p role="alert" className={`${answerBox} font-medium text-kb-red-text`}>
        {exchange.message}
      </p>
    )
  }
  const { result } = exchange
  if (!result.answered) {
    return (
      <div role="status" className="rounded-md border-2 border-dashed border-white/70 px-4 py-3 text-label leading-relaxed">
        <p className="font-bold">No data yet</p>
        <p className="text-[#ddede3]">{result.answer}</p>
      </div>
    )
  }
  return (
    <div className={answerBox}>
      <p>{result.answer}</p>
      {result.facts.length > 0 && (
        <details className="mt-2 text-tag text-kb-sub">
          <summary className="cursor-pointer font-semibold select-none">
            Based on {result.facts.length} scorecard fact{result.facts.length === 1 ? '' : 's'}
          </summary>
          <ul aria-label="Facts used" className="mt-1.5 flex flex-col gap-0.5">
            {result.facts.map((fact) => (
              <li key={fact.key}>
                {fact.label}: <span className="font-mono text-kb-ink">{String(fact.value)}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  )
}
