import { MATCHES_HASH, destinationHash, loginHash, signupHash } from '../../app/navigation'
import { BallChip } from './BallChip'
import { HeroScoreboard } from './HeroScoreboard'
import { MatchDashboard, type MatchDashboardProps } from '../home/MatchDashboard'
import { type Ball, type PreviewState, previewAt } from './previewMatch'
import { usePreviewMatch } from './usePreviewMatch'

export type LandingPageProps = MatchDashboardProps

const wrap = 'mx-auto max-w-[1440px] px-[clamp(16px,2.5vw,32px)]'
const sectionTitle = 'font-display text-[clamp(36px,4.2vw,54px)] leading-none font-bold tracking-[-0.005em] text-balance'

/**
 * Home at `#/` (claudedesigns/Home, desktop-html). The scoreboard, delivery
 * feed and chat are a scripted preview match; the match dashboard (Live,
 * Upcoming, Completed) is the real list from the server, refreshed by
 * polling. No live connection is opened here.
 */
export function LandingPage(dashboard: LandingPageProps) {
  const preview = usePreviewMatch()
  const state = previewAt(preview.n)
  const previous = previewAt(Math.max(0, preview.n - 1))

  return (
    <div className="bg-kb-paper font-body text-[17px] leading-normal text-kb-ink">
      <section
        aria-labelledby="landing-title"
        className="bg-[repeating-linear-gradient(90deg,var(--color-kb-field)_0_80px,var(--color-kb-field2)_80px_160px)] pt-[calc(clamp(32px,3.8vw,48px)+80px)] pb-[clamp(36px,5vw,64px)]"
      >
        <div className={`${wrap} flex flex-col gap-[clamp(26px,3vw,38px)]`}>
          <div className="flex flex-wrap items-end gap-x-14 gap-y-6 text-white">
            <h2 id="landing-title" className="flex-[1_1_300px] font-display text-[clamp(56px,8vw,104px)] leading-[0.88] font-extrabold tracking-[-0.01em]">
              Live cricket,{' '}
              <br />
              ball by ball.
            </h2>
            <div className="flex flex-[0_1_420px] flex-col items-start gap-[18px]">
              <p className="text-[19px] leading-[1.45]">
                Watch the scorecard update live, call the next over before it&apos;s bowled and chat with other fans. Watching is free, no
                account needed.
              </p>
              <a
                href={MATCHES_HASH}
                className="inline-flex min-h-[52px] items-center justify-center rounded-md bg-kb-yellow px-6 text-[17px] font-bold text-kb-ink hover:bg-kb-yellow-hover focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-[#2f6bff]"
              >
                Browse matches
              </a>
            </div>
          </div>

          <HeroScoreboard
            state={state}
            previous={previous}
            paused={preview.paused}
            onTogglePaused={preview.togglePaused}
            picks={preview.picks}
            onPick={preview.pick}
          />
        </div>
      </section>

      <MatchDashboard {...dashboard} />

      <DeliveriesSection state={state} />

      <HowPredictionsWork />

      <JoinSection />

      <footer className="bg-kb-night text-white">
        <div className={`${wrap} flex flex-wrap items-center gap-x-8 gap-y-3 py-[30px]`}>
          <span className="text-[23px] font-bold tracking-[-0.02em]">Krickbuzz</span>
          <nav aria-label="Footer" className="flex flex-wrap gap-x-6 gap-y-1 text-base">
            <a href={MATCHES_HASH} className="leading-[44px] text-white underline underline-offset-4 hover:text-kb-mute2">
              Matches
            </a>
            <a href={destinationHash('/predictions')} className="leading-[44px] text-white underline underline-offset-4 hover:text-kb-mute2">
              Predict
            </a>
            <a href={destinationHash('/chat')} className="leading-[44px] text-white underline underline-offset-4 hover:text-kb-mute2">
              Fan chat
            </a>
          </nav>
          <span className="ml-auto text-[15px] text-kb-mute2">Real-time cricket, ball by ball.</span>
        </div>
      </footer>
    </div>
  )
}

const CHAT = [
  { who: 'offside_anu', over: 15, text: 'Menon has not mistimed one since the powerplay.' },
  { who: 'longleg', over: 16, text: 'Titans have to bring Okafor back now.' },
  { who: 'thirdslip', over: 17, text: '170 is par here. Anything over 180 and they’re in trouble.' },
] as const

function DeliveriesSection({ state }: { state: PreviewState }) {
  const overs = `${Math.floor(state.legalBalls / 6)}.${state.legalBalls % 6}`
  return (
    <section aria-labelledby="home-deliveries" className="pb-[clamp(56px,6.5vw,84px)]">
      <div className={`${wrap} flex flex-col gap-7`}>
        <div className="flex flex-col gap-2.5">
          <h2 id="home-deliveries" className={sectionTitle}>
            Every delivery, as it lands
          </h2>
          <p className="text-lg text-kb-sub">Strikers v Titans, a preview match. New balls appear at the top.</p>
        </div>
        <div className="flex flex-wrap items-stretch gap-6">
          <div className="min-w-0 flex-[1.25_1_340px] rounded-[10px] bg-white px-[clamp(18px,2.2vw,28px)] py-2">
            <ol className="m-0 list-none p-0">
              {state.feed.map((f) => (
                <li key={f.over} className="flex min-h-[58px] items-start gap-4 border-b border-kb-rule2 py-4 last:border-b-transparent">
                  <BallChip ball={f.ball} dark={false} />
                  <div className="min-w-0">
                    <div className="text-[17px] leading-[1.35] font-bold">
                      {f.over} {f.who}
                    </div>
                    <div className="text-base leading-[1.45] text-kb-sub">{f.text}</div>
                  </div>
                </li>
              ))}
            </ol>
          </div>

          <div className="flex min-w-0 flex-[1_1_320px] flex-col gap-6">
            <div className="rounded-[10px] bg-white px-[clamp(18px,2.2vw,28px)] py-6">
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5">
                <h3 className="font-display text-[28px] leading-[1.1] font-bold">Runs in each over</h3>
                <span className="inline-flex items-center gap-[7px] text-[15px] text-kb-sub">
                  <span aria-hidden="true" className="size-2.5 rounded-full bg-kb-red" />
                  Wicket
                </span>
              </div>
              <div role="img" aria-label={`Runs per over for Strikers, ${state.runs} for ${state.wickets} after ${overs} overs`} className="mt-3.5 flex h-[178px] items-end gap-[3px]">
                {state.bars.map((b) => (
                  <div key={b.over} className="flex min-w-0 flex-1 flex-col items-center gap-1">
                    <span className={`size-2.5 rounded-full bg-kb-red ${b.wicket ? 'block' : 'hidden'}`} />
                    <span className="text-xs leading-[14px] font-semibold">{b.runs ?? ''}</span>
                    <span
                      className={`w-full rounded-t-[2px] ${b.runs === null ? 'bg-kb-rule' : b.current ? 'bg-kb-ink' : 'bg-kb-bar'}`}
                      style={{ height: b.runs === null ? 3 : Math.max(3, Math.round(b.runs * 8)) }}
                    />
                    <span className="text-xs leading-[14px] text-kb-sub2">{b.over}</span>
                  </div>
                ))}
              </div>
            </div>

            <div className="flex flex-1 flex-col gap-[18px] rounded-[10px] bg-white px-[clamp(18px,2.2vw,28px)] py-6">
              <h3 className="font-display text-[28px] leading-[1.1] font-bold">Fan chat</h3>
              <ul className="m-0 flex list-none flex-col gap-3.5 p-0">
                {CHAT.map((c) => (
                  <li key={c.who} className="flex flex-col gap-[3px]">
                    <span className="text-sm text-kb-sub2">
                      <strong className="font-bold text-kb-ink">{c.who}</strong> in over {c.over}
                    </span>
                    <span className="text-base leading-[1.45]">{c.text}</span>
                  </li>
                ))}
              </ul>
              <a
                href={loginHash('/chat')}
                className="mt-auto inline-flex min-h-12 items-center justify-center rounded-md border-2 border-kb-green font-semibold text-kb-green hover:text-kb-green-dark"
              >
                Log in to chat
              </a>
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}

const STEPS: readonly { title: string; text: string; balls: readonly (Ball | null)[]; total?: number }[] = [
  { title: 'Pick a range', text: 'While one over is being bowled, choose how many runs the next one goes for.', balls: [1, 4, 0, null, null, null] },
  { title: 'It locks on ball one', text: 'Change your mind as often as you like until the first ball of that over.', balls: [1, null, null, null, null, null] },
  { title: 'See if you called it', text: 'Your result appears on the scoreboard as soon as the sixth ball is done.', balls: [1, 0, 4, 1, 2, 1], total: 9 },
]

function HowPredictionsWork() {
  return (
    <section aria-labelledby="home-predict" className="bg-kb-yellow py-[clamp(52px,6.5vw,84px)]">
      <div className={`${wrap} flex flex-col gap-[clamp(32px,4vw,48px)]`}>
        <div className="flex flex-wrap items-center justify-between gap-x-10 gap-y-[22px]">
          <h2 id="home-predict" className="flex-[1_1_300px] font-display text-[clamp(44px,6vw,78px)] leading-[0.92] font-bold tracking-[-0.005em] text-balance">
            Call the next over before it&apos;s bowled
          </h2>
          <a
            href={destinationHash('/predictions')}
            className="inline-flex min-h-[52px] items-center justify-center rounded-md bg-kb-ink px-6 text-[17px] font-bold text-white hover:bg-kb-night2"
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
                    className={`inline-flex size-10 items-center justify-center rounded-full border-2 font-display text-[22px] leading-none font-bold ${b === null ? 'border-kb-yellow-line bg-transparent' : 'border-kb-ink bg-kb-ink text-white'}`}
                  >
                    {b === null ? '' : b === 0 ? '•' : b}
                  </span>
                ))}
                {s.total !== undefined && <span className="ml-1.5 font-display text-[26px] font-bold whitespace-nowrap">= {s.total}</span>}
              </div>
              <h3 className="mt-1.5 font-display text-[28px] leading-[1.05] font-bold">{s.title}</h3>
              <p className="max-w-[34ch] text-[17px] leading-normal">{s.text}</p>
            </li>
          ))}
        </ol>
      </div>
    </section>
  )
}

const FEATURES: readonly { label: string; anonymous: boolean }[] = [
  { label: 'Live scores', anonymous: true },
  { label: 'Ball-by-ball updates', anonymous: true },
  { label: 'Predict the next over', anonymous: false },
  { label: 'Chat with other fans', anonymous: false },
]

function Included() {
  return (
    <svg role="img" aria-label="Included" width="22" height="22" viewBox="0 0 22 22" fill="none" stroke="#146C43" strokeWidth="3" className="mx-auto">
      <path d="M4 11.5l5 5L18 6" />
    </svg>
  )
}

function JoinSection() {
  return (
    <section aria-labelledby="home-join" className="py-[clamp(52px,6.5vw,84px)]">
      <div className={`${wrap} flex flex-wrap items-center gap-x-[72px] gap-y-9`}>
        <div className="flex flex-[1_1_300px] flex-col items-start gap-[18px]">
          <h2 id="home-join" className={sectionTitle}>
            Watch without an account. Join in with one.
          </h2>
          <p className="max-w-[42ch] text-lg text-kb-sub">Every score is open to everyone. Sign up, also free, when you want to predict and chat.</p>
          <a
            href={signupHash('/matches')}
            className="inline-flex min-h-[52px] items-center justify-center rounded-md bg-kb-green px-6 text-[17px] font-bold text-white hover:bg-kb-green-dark"
          >
            Create a free account
          </a>
        </div>
        <table className="w-full max-w-[620px] flex-[1_1_340px] border-separate border-spacing-0">
          <thead>
            <tr>
              <th scope="col" className="w-1/2 border-b-2 border-kb-ink pb-3.5 text-left text-base">
                <span className="sr-only">Feature</span>
              </th>
              <th scope="col" className="w-1/4 border-b-2 border-kb-ink px-1 pb-3.5 align-bottom text-base leading-tight">
                No account
              </th>
              <th scope="col" className="w-1/4 border-b-2 border-kb-ink px-1 pb-3.5 align-bottom text-base leading-tight">
                Free account
              </th>
            </tr>
          </thead>
          <tbody>
            {FEATURES.map((f, i) => {
              const cell = `py-4 text-[17px] ${i < FEATURES.length - 1 ? 'border-b border-kb-rule' : ''}`
              return (
                <tr key={f.label}>
                  <th scope="row" className={`${cell} text-left font-medium`}>
                    {f.label}
                  </th>
                  <td className={`${cell} text-center`}>{f.anonymous ? <Included /> : <span className="text-[15px] text-kb-sub2">No</span>}</td>
                  <td className={`${cell} text-center`}>
                    <Included />
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </section>
  )
}
