import { destinationHash, loginHash, routeDestination, useRoute } from '../../../app/navigation'
import { useAuth } from '../useAuth'

/**
 * The header's account button: a profile icon that opens the profile page
 * once signed in, and the login page (which links to sign-up) before that.
 * Logging out lives in the site menu.
 */
export function HeaderAuth() {
  const { state } = useAuth()
  // Return to the page the visitor is on after logging in.
  const next = routeDestination(useRoute())
  const authenticated = state.status === 'authenticated'

  return (
    <a
      href={authenticated ? destinationHash('/profile') : loginHash(next)}
      aria-label={authenticated ? 'Your profile' : 'Log in or sign up'}
      title={authenticated ? state.user.name : 'Log in or sign up'}
      className="flex size-10 items-center justify-center rounded-full border border-white/15 text-white transition-colors hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
    >
      <ProfileIcon />
    </a>
  )
}

function ProfileIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="8" r="4" />
      <path d="M4 21c0-4 3.6-7 8-7s8 3 8 7" />
    </svg>
  )
}
