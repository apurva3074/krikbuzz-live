import { loginHash, signupHash } from '../../../app/navigation'
import { useAuth } from '../useAuth'

const linkClass =
  'rounded-md px-3 py-1.5 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400'

/**
 * The header's account area: Login / Sign Up for visitors, the user's name
 * and Logout once authenticated. Logging out only forgets the token; the
 * live match keeps running.
 */
export function HeaderAuth() {
  const { state, logout, retry } = useAuth()

  if (state.status === 'authenticated') {
    return (
      <div className="flex items-center gap-3">
        <span className="max-w-[12rem] truncate text-sm text-slate-300" title={state.user.name}>
          Signed in as <span className="font-medium text-slate-100">{state.user.name}</span>
        </span>
        <button type="button" onClick={logout} className={`${linkClass} border border-slate-700 text-slate-200 hover:bg-slate-800`}>
          Logout
        </button>
      </div>
    )
  }

  if (state.status === 'unknown') {
    if (state.restoreError === null) {
      return (
        <span role="status" className="text-sm text-slate-400">
          Checking sign-in…
        </span>
      )
    }
    return (
      <div role="status" className="flex items-center gap-2 text-sm text-amber-300">
        <span>Couldn&apos;t verify your sign-in.</span>
        <button type="button" onClick={retry} className={`${linkClass} border border-amber-800 text-amber-200 hover:bg-amber-950`}>
          Retry
        </button>
      </div>
    )
  }

  return (
    <nav aria-label="Account" className="flex items-center gap-2">
      <a href={loginHash()} className={`${linkClass} text-slate-200 hover:bg-slate-800`}>
        Login
      </a>
      <a href={signupHash()} className={`${linkClass} bg-emerald-500 text-slate-950 hover:bg-emerald-400`}>
        Sign Up
      </a>
    </nav>
  )
}
