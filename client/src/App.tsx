import { type Route, destinationHash, matchHash, navigate, parseRoute, useRoute } from './app/navigation'
import { SiteFooter } from './app/SiteFooter'
import { SiteHeader } from './app/SiteHeader'
import { AdminPage } from './features/admin/AdminPage'
import type { AdminApi } from './features/admin/admin.api'
import { AuthProvider } from './features/auth/AuthProvider'
import { LoginPage } from './features/auth/components/LoginPage'
import { SignupPage } from './features/auth/components/SignupPage'
import type { LiveSessionFactory } from './features/live-match/hooks/liveSessionStore'
import { HomePage } from './features/home/HomePage'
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
  // The pages of the new design: full width, running up under the floating header.
  const fullBleed = onHome || page.page === 'match' || page.page === 'profile' || page.page === 'leaderboard'

  return (
    <div className={`flex min-h-dvh flex-col ${fullBleed ? 'bg-kb-paper' : 'bg-slate-950'} text-slate-100`}>
      <div inert={authOpen} aria-hidden={authOpen || undefined} className="flex flex-1 flex-col">
        <SiteHeader />

        {fullBleed ? (
          // These pages run up under the floating header (its height: top gap + 56px pill).
          <main className="-mt-[68px] flex flex-1 flex-col sm:-mt-[72px]">
            {page.page === 'profile' && <ProfilePage api={predictionsApi} />}
            {page.page === 'leaderboard' && <LeaderboardPage api={predictionsApi} />}
            {onHome ? (
              <HomePage />
            ) : (
              page.page === 'match' && (
                <LiveMatchPage
                  createSession={createSession}
                  matchId={page.matchId}
                  onSelectMatch={(id) => navigate(matchHash(id))}
                  heading={
                    <>
                      <h2 className="font-display text-hero leading-[0.88] font-extrabold tracking-[-0.01em]">Match Centre</h2>
                      <p className="mt-4 max-w-[46ch] text-intro leading-[1.45]">
                        Real-time cricket, ball by ball. Call the next over before it&rsquo;s bowled and talk it through with other fans.
                      </p>
                    </>
                  }
                  renderMatchExtras={(extras) => (
                    <PredictionPanel {...extras} api={predictionsApi} focus={route.page === 'match' && route.section === '/predictions'} />
                  )}
                  renderMatchChat={(extras) => <ChatPanel {...extras} api={chatApi} focus={route.page === 'match' && route.section === '/chat'} />}
                  renderMatchAside={(extras) => <AskMatchPanel match={extras.match} api={askApi} />}
                />
              )
            )}
          </main>
        ) : (
          <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-6 px-4 py-8 sm:px-6">
            {page.page === 'admin' && <AdminPage api={adminApi} />}
          </main>
        )}

        <SiteFooter />
      </div>

      {route.page === 'login' && <LoginPage next={route.next} />}
      {route.page === 'signup' && <SignupPage next={route.next} />}
    </div>
  )
}

export default App
