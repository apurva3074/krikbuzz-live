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

/**
 * A full-screen page drawn above the (still mounted) page it returns to:
 * a slim top bar with the logo and a back link, then a narrow centred form
 * column. Escape or the back link returns without interrupting the live
 * session.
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
    <div role="dialog" aria-modal="true" aria-labelledby="auth-page-title" className="fixed inset-0 z-40 overflow-y-auto bg-slate-950">
      {/* A soft glow from the top, behind the form. */}
      <div aria-hidden="true" className="pointer-events-none fixed inset-x-0 top-0 h-80 bg-[radial-gradient(ellipse_at_top,rgb(16_185_129/0.14),transparent_70%)]" />

      <div className="relative flex min-h-full flex-col">
        <div className="border-b border-slate-800/80">
          <div className="mx-auto flex w-full max-w-5xl items-center justify-between gap-3 px-4 py-4 sm:px-6">
            <span className="text-2xl font-bold tracking-tight">
              Krick<span className="text-emerald-400">buzz</span>
            </span>
            <a
              href={backHref}
              className="rounded-md px-2 py-1 text-sm text-slate-300 hover:text-white focus-visible:outline-2 focus-visible:outline-emerald-400"
            >
              &larr; {backLabel}
            </a>
          </div>
        </div>

        <div className="flex flex-1 justify-center px-4 pt-12 pb-16 sm:pt-16">
          <div className="flex w-full max-w-sm flex-col gap-8">
            <div className="flex flex-col gap-3">
              <h2
                id="auth-page-title"
                ref={headingRef}
                tabIndex={-1}
                className="font-display text-4xl leading-none font-bold tracking-tight text-white uppercase focus:outline-none sm:text-5xl"
              >
                {title}
              </h2>
              <p className="text-base leading-relaxed text-slate-400">{subtitle}</p>
            </div>
            {children}
            <div className="flex flex-col gap-3 text-sm text-slate-400">{footer}</div>
          </div>
        </div>
      </div>
    </div>
  )
}
