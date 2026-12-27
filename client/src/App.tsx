import { BackendStatus } from './app/BackendStatus'
import { useRoute } from './app/navigation'
import { AuthProvider } from './features/auth/AuthProvider'
import { HeaderAuth } from './features/auth/components/HeaderAuth'
import { LoginPage } from './features/auth/components/LoginPage'
import { SignupPage } from './features/auth/components/SignupPage'
import type { LiveSessionFactory } from './features/live-match/hooks/liveSessionStore'
import { LiveMatchPage } from './features/live-match/pages/LiveMatchPage'
import { PredictionPanel } from './features/predictions/components/PredictionPanel'
import type { PredictionsApi } from './features/predictions/predictions.api'
import type { AuthStore } from './features/auth/authStore'
import type { ChatApi } from './features/chat/chat.api'
import { ChatPanel } from './features/chat/components/ChatPanel'

export interface AppProps {
  /** Injectable for tests; defaults to the real store on localStorage. */
  authStore?: AuthStore
  /** Injectable for tests; defaults to a real LiveMatchSession. */
  createSession?: LiveSessionFactory
  /** Injectable for tests; defaults to the real predictions API. */
  predictionsApi?: PredictionsApi
  /** Injectable for tests; defaults to the real chat API. */
  chatApi?: ChatApi
}

/**
 * The shell. The public match page is always mounted (its live session and
 * WebSocket are never restarted by authentication); the login and signup
 * pages are drawn above it, and logging in or out changes only the header
 * and the prediction panel.
 */
function App({ authStore, createSession, predictionsApi, chatApi }: AppProps = {}) {
  return (
    <AuthProvider store={authStore}>
      <Shell createSession={createSession} predictionsApi={predictionsApi} chatApi={chatApi} />
    </AuthProvider>
  )
}

function Shell({ createSession, predictionsApi, chatApi }: Pick<AppProps, 'createSession' | 'predictionsApi' | 'chatApi'>) {
  const route = useRoute()
  const authOpen = route.page !== 'match'

  return (
    <div className="flex min-h-dvh flex-col bg-slate-950 text-slate-100">
      <div inert={authOpen} aria-hidden={authOpen || undefined} className="flex flex-1 flex-col">
        <header className="border-b border-slate-800">
          <div className="mx-auto flex w-full max-w-5xl flex-wrap items-center justify-between gap-3 px-4 py-4 sm:px-6">
            <h1 className="text-2xl font-bold tracking-tight">
              Krick<span className="text-emerald-400">buzz</span>
            </h1>
            <div className="flex flex-wrap items-center gap-3">
              <BackendStatus />
              <HeaderAuth />
            </div>
          </div>
        </header>

        <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-6 px-4 py-8 sm:px-6">
          <p className="max-w-prose text-base text-slate-300 sm:text-lg">Real-time cricket, ball by ball.</p>
          <LiveMatchPage
            createSession={createSession}
            renderMatchExtras={(extras) => (
              <>
                <PredictionPanel {...extras} api={predictionsApi} focus={route.page === 'match' && route.section === '/predictions'} />
                <ChatPanel {...extras} api={chatApi} focus={route.page === 'match' && route.section === '/chat'} />
              </>
            )}
          />
        </main>
      </div>

      {route.page === 'login' && <LoginPage next={route.next} />}
      {route.page === 'signup' && <SignupPage next={route.next} />}
    </div>
  )
}

export default App
