import { destinationHash } from '../../app/navigation'

type StepBall = number | null

const wrap = 'mx-auto max-w-[1440px] px-[clamp(16px,2.5vw,32px)]'

const STEPS: readonly { title: string; text: string; balls: readonly StepBall[]; total?: number }[] = [
  { title: 'Pick a range', text: 'While one over is being bowled, choose how many runs the next one goes for.', balls: [1, 4, 0, null, null, null] },
  { title: 'It locks on ball one', text: 'Change your mind as often as you like until the first ball of that over.', balls: [1, null, null, null, null, null] },
  { title: 'See if you called it', text: 'Your result appears on the scoreboard as soon as the sixth ball is done.', balls: [1, 0, 4, 1, 2, 1], total: 9 },
]

/** The yellow "Call the next over before it’s bowled" explainer: the three steps of a prediction. */
export function HowPredictionsWork() {
  return (
    <section aria-labelledby="home-predict" className="bg-kb-yellow py-[clamp(52px,6.5vw,84px)]">
      <div className={`${wrap} flex flex-col gap-[clamp(32px,4vw,48px)]`}>
        <div className="flex flex-wrap items-center justify-between gap-x-10 gap-y-[22px]">
          <h2 id="home-predict" className="flex-[1_1_300px] font-display text-feature-title leading-[0.92] font-bold tracking-[-0.005em] text-balance">
            Call the next over before it’s bowled
          </h2>
          <a
            href={destinationHash('/predictions')}
            className="inline-flex min-h-[52px] items-center justify-center rounded-md bg-kb-ink px-6 text-body font-bold text-white hover:bg-kb-night2"
          >
            Make a prediction
          </a>
        </div>
        <ol className="m-0 grid list-none grid-cols-[repeat(auto-fit,minmax(min(300px,100%),1fr))] gap-x-10 gap-y-9 p-0">
          {STEPS.map((s) => (
            <li key={s.title} className="flex flex-col gap-3.5">
              <div aria-hidden="true" className="flex items-center gap-1.5">
                {s.balls.map((b, i) => (
                  <span
                    key={i}
                    className={`inline-flex size-10 items-center justify-center rounded-full border-2 font-display text-chip leading-none font-bold ${b === null ? 'border-kb-yellow-line bg-transparent' : 'border-kb-ink bg-kb-ink text-white'}`}
                  >
                    {b === null ? '' : b === 0 ? '•' : b}
                  </span>
                ))}
                {s.total !== undefined && <span className="ml-1.5 font-display text-callout font-bold whitespace-nowrap">= {s.total}</span>}
              </div>
              <h3 className="mt-1.5 font-display text-figure leading-[1.05] font-bold">{s.title}</h3>
              <p className="max-w-[34ch] text-body leading-normal">{s.text}</p>
            </li>
          ))}
        </ol>
      </div>
    </section>
  )
}

