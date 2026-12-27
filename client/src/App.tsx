import { type Route, destinationHash, matchHash, navigate, parseRoute, useRoute } from './app/navigation'
import { SiteHeader } from './app/SiteHeader'
import { AdminPage } from './features/admin/AdminPage'
import type { AdminApi } from './features/admin/admin.api'
import { AuthProvider } from './features/auth/AuthProvider'
import { LoginPage } from './features/auth/components/LoginPage'
import { SignupPage } from './features/auth/components/SignupPage'
import type { LiveSessionFactory } from './features/live-match/hooks/liveSessionStore'
import { LandingPage } from './features/landing/LandingPage'
import { LeaderboardPage } from './features/leaderboard/LeaderboardPage'
import { LiveMatchPage } from './features/live-match/pages/LiveMatchPage'
import { PredictionPanel } from './features/predictions/components/PredictionPanel'
import type { PredictionsApi } from './features/predictions/predictions.api'
import { ProfilePage } from './features/profile/ProfilePage'
import type { AuthStore } from './features/auth/authStore'
import type { ChatApi } from './features/chat/chat.api'
import { ChatPanel } from './features/chat/components/ChatPanel'
import type { AskApi } from './features/ask/ask.api'
import { AskMatchPanel } from './features/ask/components/AskMatchPanel'

export interface AppProps {
  /** Injectable for tests; defaults to the real store on localStorage. */
  authStore?: AuthStore
  /** Injectable for tests; defaults to a real LiveMatchSession. */
  createSession?: LiveSessionFactory
  /** Injectable for tests; defaults to the real predictions API. */
  predictionsApi?: PredictionsApi
  /** Injectable for tests; defaults to the real chat API. */
  chatApi?: ChatApi
  /** Injectable for tests; defaults to the real admin API. */
  adminApi?: AdminApi
  /** Injectable for tests; defaults to the real Ask the Match API. */
  askApi?: AskApi
}

type ShellProps = Omit<AppProps, 'authStore'>

/**
 * The shell. Home (`#/`) is the match dashboard; the Match Centre
 * (`#/matches`, `#/matches/<id>`, `#/predictions`, `#/chat`), Leaderboard,
 * Profile and Admin are the other pages. The login and signup pages are
 * drawn above the page they return to, so that page stays mounted (the
 * Match Centre's live session and WebSocket are never restarted by
 * authentication), and logging in or out changes only what depends on it.
 */
function App({ authStore, ...shell }: AppProps = {}) {
  return (
    <AuthProvider store={authStore}>
      <Shell {...shell} />
    </AuthProvider>
  )
}

/** The page under the auth overlay: the route itself, or the one login/signup returns to. */
function pageRoute(route: Route): Route {
  return route.page === 'login' || route.page === 'signup' ? parseRoute(destinationHash(route.next)) : route
}

function Shell({ createSession, predictionsApi, chatApi, adminApi, askApi }: ShellProps) {
  const route = useRoute()
  const authOpen = route.page === 'login' || route.page === 'signup'
  const page = pageRoute(route)
  const onHome = page.page === 'home'

  return (
    <div className={`flex min-h-dvh flex-col ${onHome ? 'bg-kb-paper' : 'bg-slate-950'} text-slate-100`}>
      <div inert={authOpen} aria-hidden={authOpen || undefined} className="flex flex-1 flex-col">
        <SiteHeader />

        {onHome ? (
          // The hero runs up under the floating header (its height: top gap + 56px pill).
          <main className="-mt-[68px] flex flex-1 flex-col sm:-mt-[72px]">
            <LandingPage />
          </main>
        ) : (
          <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-6 px-4 py-8 sm:px-6">
            {page.page === 'match' && (
              <>
                <div className="flex flex-col gap-1">
                  <h2 className="text-3xl font-bold tracking-tight text-white">Match Centre</h2>
                  <p className="max-w-prose text-base text-slate-300 sm:text-lg">Real-time cricket, ball by ball.</p>
                </div>
                <LiveMatchPage
                  createSession={createSession}
                  matchId={page.matchId}
                  onSelectMatch={(id) => navigate(matchHash(id))}
                  renderMatchExtras={(extras) => (
                    <>
                      <PredictionPanel {...extras} api={predictionsApi} focus={route.page === 'match' && route.section === '/predictions'} />
                      <AskMatchPanel match={extras.match} api={askApi} />
                      <ChatPanel {...extras} api={chatApi} focus={route.page === 'match' && route.section === '/chat'} />
                    </>
                  )}
                />
              </>
            )}
            {page.page === 'leaderboard' && <LeaderboardPage api={predictionsApi} />}
            {page.page === 'profile' && <ProfilePage api={predictionsApi} />}
            {page.page === 'admin' && <AdminPage api={adminApi} />}
          </main>
        )}
      </div>

      {route.page === 'login' && <LoginPage next={route.next} />}
      {route.page === 'signup' && <SignupPage next={route.next} />}
    </div>
  )
}

export default App
