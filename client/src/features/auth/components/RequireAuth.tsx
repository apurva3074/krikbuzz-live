import type { ReactNode } from 'react'
import { type Destination, loginHash, signupHash } from '../../../app/navigation'
import type { AuthUser, UserRole } from '../auth.types'
import { useAuth } from '../useAuth'

export interface RequireAuthProps {
  /** Where the login and signup pages return to. */
  next: Destination
  /** Only users with this role see the content. The server enforces it as well. */
  role?: UserRole
  /** What the page is, for the sign-in prompt: "your profile". */
  purpose: string
  children: (user: AuthUser) => ReactNode
  /** The page's palette: the light pages of the new design, or the dark ones (default). */
  tone?: 'dark' | 'light'
}

const button = 'inline-flex min-h-11 items-center justify-center rounded-md px-4 font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400'

/**
 * Renders its content only for a signed-in user (with `role`, when given),
 * and otherwise says why not: the sign-in is being checked, could not be
 * checked, the visitor is not signed in, or the account lacks the role.
 * This only decides what the page shows; the API authorizes every request.
 */
export function RequireAuth({ next, role, purpose, children, tone = 'dark' }: RequireAuthProps) {
  const { state, retry } = useAuth()
  const light = tone === 'light'

  if (state.status === 'unknown') {
    if (state.restoreError === null) {
      return (
        <p role="status" className={light ? 'text-kb-sub' : 'text-slate-400'}>
          Checking your sign-in…
        </p>
      )
    }
    return (
      <div role="alert" className="flex flex-wrap items-center gap-3 text-amber-300">
        <span>Couldn&apos;t verify your sign-in.</span>
        <button type="button" onClick={retry} className={`${button} border border-amber-800 text-amber-200 hover:bg-amber-950`}>
          Retry
        </button>
      </div>
    )
  }

  if (state.status === 'anonymous') {
    return (
      <div className={`flex flex-col items-start gap-4 rounded-[10px] p-6 ${light ? 'max-w-[560px] bg-white text-kb-ink' : 'border border-slate-800 bg-slate-900'}`}>
        <p className={`text-lg ${light ? 'text-kb-sub' : 'text-slate-200'}`}>Log in to see {purpose}.</p>
        <div className="flex flex-wrap gap-3">
          <a href={loginHash(next)} className={`${button} ${light ? 'bg-kb-yellow font-bold text-kb-ink hover:bg-kb-yellow-hover' : 'bg-white text-slate-950 hover:bg-emerald-400'}`}>
            Log in
          </a>
          <a href={signupHash(next)} className={`${button} ${light ? 'border-2 border-kb-green text-kb-green hover:bg-kb-hover' : 'border border-slate-700 text-slate-100 hover:bg-slate-800'}`}>
            Create a free account
          </a>
        </div>
      </div>
    )
  }

  if (role !== undefined && state.user.role !== role) {
    return (
      <div role="alert" className="rounded-xl border border-slate-800 bg-slate-900 p-6 text-slate-200">
        {purpose.charAt(0).toUpperCase() + purpose.slice(1)} is only for {role === 'ADMIN' ? 'admins' : role.toLowerCase()}. You&apos;re signed in as{' '}
        {state.user.name}.
      </div>
    )
  }

  return <>{children(state.user)}</>
}
