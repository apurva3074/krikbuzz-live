import { loginHash, routeDestination, signupHash, useRoute } from '../../../app/navigation'
import { useAuth } from '../useAuth'

const linkClass =
  'rounded-full px-4 py-2 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400'

/**
 * The header's account area: Login / Sign Up for visitors, the user's name
 * and Logout once authenticated. Logging out only forgets the token; the
 * live match keeps running.
 */
export function HeaderAuth() {
  const { state, logout, retry } = useAuth()
  // Return to the page the visitor is on (the landing page or the matches).
  const next = routeDestination(useRoute())

  if (state.status === 'authenticated') {
    return (
      <div className="flex items-center gap-3">
        <span className="max-w-[10rem] truncate text-sm text-slate-300" title={state.user.name}>
          Signed in as <span className="font-medium text-slate-100">{state.user.name}</span>
        </span>
        <button type="button" onClick={logout} className={`${linkClass} border border-slate-700 text-slate-100 hover:bg-slate-800`}>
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
    <nav aria-label="Account" className="flex items-center gap-1">
      <a href={loginHash(next)} className={`${linkClass} text-slate-100 hover:text-white`}>
        Login
      </a>
      <a href={signupHash(next)} className={`${linkClass} bg-white text-slate-950 hover:bg-emerald-400`}>
        Sign Up
      </a>
    </nav>
  )
}
