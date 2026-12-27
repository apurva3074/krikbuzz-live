import { type ReactNode, useEffect, useRef } from 'react'
import { HOME_HASH } from '../../../app/navigation'

export interface AuthPageShellProps {
  title: string
  subtitle: string
  /** Where the back link (and Escape) leads: the page the visitor came from. */
  backHref: string
  children: ReactNode
  footer: ReactNode
}

const POINTS = ['AI commentary on every ball', 'A leaderboard for each match', 'Chat with other fans'] as const

const focusRing = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-kb-ink'

/**
 * A full-screen page drawn above the (still mounted) page it returns to, in
 * the home page's look: a yellow brand panel (the hero's line and what an
 * account unlocks) beside a paper-coloured form column, stacked on phones.
 * Escape or the back link returns without interrupting the live session.
 */
export function AuthPageShell({ title, subtitle, backHref, children, footer }: AuthPageShellProps) {
  const headingRef = useRef<HTMLHeadingElement>(null)
  const backLabel = backHref === HOME_HASH ? 'Back to home' : 'Back to the match'

  useEffect(() => {
    headingRef.current?.focus()
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') window.location.hash = backHref
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [backHref])

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="auth-page-title"
      className="fixed inset-0 z-40 overflow-y-auto bg-kb-paper font-body text-kb-ink"
    >
      <div className="grid min-h-full lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
        <aside className="relative flex flex-col gap-8 overflow-hidden bg-kb-yellow px-[clamp(20px,4vw,56px)] pt-5 pb-8 max-sm:gap-6 max-sm:px-5 max-sm:pb-7 lg:pb-[clamp(32px,4vw,56px)]">
          <div className="relative flex items-center justify-between gap-3">
            <a href={HOME_HASH} className={`rounded-sm text-logo font-bold tracking-tight ${focusRing}`}>
              Krick<span className="text-kb-green">buzz</span>
            </a>
            <a href={backHref} className={`inline-flex min-h-11 items-center rounded-md px-2 py-1 text-label font-semibold underline-offset-4 hover:underline max-sm:px-0 max-sm:text-secondary max-sm:font-bold lg:hidden ${focusRing}`}>
              &larr; {backLabel}
            </a>
          </div>

          <div className="relative flex flex-1 flex-col justify-center gap-6 max-sm:mt-auto max-sm:flex-none max-sm:gap-0">
            <p className="max-w-[12ch] font-display text-hero leading-[0.88] font-extrabold tracking-[-0.012em]">Call the next over before it’s bowled.</p>
            <ul className="flex flex-col gap-3 border-t border-kb-ink/15 pt-6 text-body font-semibold max-sm:mt-[18px] max-sm:gap-2.5 max-sm:border-kb-ink/20 max-sm:pt-4 max-sm:text-[15px]">
              {POINTS.map((point) => (
                <li key={point} className="flex items-center gap-2.5">
                  <span aria-hidden="true" className="size-3 shrink-0 rounded-full bg-kb-green max-sm:size-2.5" />
                  {point}
                </li>
              ))}
            </ul>
          </div>

          <p className="relative text-label font-medium text-kb-ink/70 max-sm:mt-auto max-sm:text-[13px] max-sm:text-kb-yellow-deep sm:max-lg:hidden">Watching live cricket is free. No account needed.</p>

          {/* A faint ball seam in the corner, for texture. */}
          <svg aria-hidden="true" viewBox="0 0 200 200" className="pointer-events-none absolute -right-[60px] -bottom-[70px] size-[220px] text-kb-ink/[0.07] sm:max-lg:hidden lg:-right-16 lg:-bottom-16 lg:size-72">
            <circle cx="100" cy="100" r="96" fill="currentColor" />
            <path d="M58 14c26 52 26 120 0 172M142 14c-26 52-26 120 0 172" fill="none" stroke="#FFCE1F" strokeWidth="4" strokeDasharray="8 7" opacity="0.6" />
          </svg>
        </aside>

        <div className="flex flex-col px-[clamp(20px,4vw,56px)] pt-5 pb-12 max-sm:px-5 max-sm:pt-8">
          <div className="hidden justify-end lg:flex">
            <a href={backHref} className={`rounded-md px-2 py-1 text-label font-semibold text-kb-sub underline-offset-4 hover:text-kb-ink hover:underline ${focusRing}`}>
              &larr; {backLabel}
            </a>
          </div>

          <div className="flex flex-1 items-center justify-center pt-8 max-sm:pt-0 lg:pt-0">
            <div className="flex w-full max-w-[420px] flex-col gap-7 max-sm:max-w-[470px] max-sm:gap-[26px]">
              <div className="flex flex-col gap-3">
                <h2
                  id="auth-page-title"
                  ref={headingRef}
                  tabIndex={-1}
                  className="font-display text-auth-title leading-none font-bold tracking-[-0.005em] focus:outline-none"
                >
                  {title}
                </h2>
                <p className="text-body leading-relaxed text-kb-sub max-sm:text-[16px] max-sm:leading-[1.55]">{subtitle}</p>
              </div>
              {children}
              <div className="flex flex-col gap-2 border-t border-kb-rule pt-5 text-label text-kb-sub max-sm:gap-2.5 max-sm:text-secondary">{footer}</div>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
