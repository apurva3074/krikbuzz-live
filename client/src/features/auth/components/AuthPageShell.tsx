import { type ReactNode, useEffect, useRef } from 'react'

export interface AuthPageShellProps {
  title: string
  subtitle: string
  /** Where "Back to the match" leads. */
  backHref: string
  children: ReactNode
  footer: ReactNode
}

/**
 * A full-screen page above the (still mounted) match page: on small screens
 * it fills the viewport, on larger ones it is a centred card. Escape or
 * "Back to the match" returns without interrupting the live session.
 */
export function AuthPageShell({ title, subtitle, backHref, children, footer }: AuthPageShellProps) {
  const headingRef = useRef<HTMLHeadingElement>(null)

  useEffect(() => {
    headingRef.current?.focus()
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') window.location.hash = backHref
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [backHref])

  return (
    <div role="dialog" aria-modal="true" aria-labelledby="auth-page-title" className="fixed inset-0 z-40 overflow-y-auto bg-slate-950/95 backdrop-blur-sm">
      <div className="flex min-h-full items-start justify-center px-4 py-6 sm:items-center sm:py-12">
        <div className="flex w-full max-w-md flex-col gap-6 rounded-xl border border-slate-800 bg-slate-900 p-6 shadow-xl sm:p-8">
          <div className="flex items-center justify-between gap-3">
            <span className="text-lg font-bold tracking-tight">
              Krick<span className="text-emerald-400">buzz</span>
            </span>
            <a href={backHref} className="rounded-md px-2 py-1 text-sm text-slate-300 hover:bg-slate-800 hover:text-slate-100 focus-visible:outline-2 focus-visible:outline-emerald-400">
              Back to the match
            </a>
          </div>
          <div className="flex flex-col gap-1">
            <h2 id="auth-page-title" ref={headingRef} tabIndex={-1} className="text-2xl font-semibold tracking-tight text-slate-50 focus:outline-none">
              {title}
            </h2>
            <p className="text-sm text-slate-400">{subtitle}</p>
          </div>
          {children}
          <div className="border-t border-slate-800 pt-4 text-sm text-slate-400">{footer}</div>
        </div>
      </div>
    </div>
  )
}
