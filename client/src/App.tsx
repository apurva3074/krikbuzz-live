import { BackendStatus } from './app/BackendStatus'
import { LiveMatchPage } from './features/live-match/pages/LiveMatchPage'

function App() {
  return (
    <div className="flex min-h-dvh flex-col bg-slate-950 text-slate-100">
      <header className="border-b border-slate-800">
        <div className="mx-auto flex w-full max-w-5xl flex-wrap items-center justify-between gap-3 px-4 py-4 sm:px-6">
          <h1 className="text-2xl font-bold tracking-tight">
            Krick<span className="text-emerald-400">buzz</span>
          </h1>
          <BackendStatus />
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-6 px-4 py-8 sm:px-6">
        <p className="max-w-prose text-base text-slate-300 sm:text-lg">Real-time cricket, ball by ball.</p>
        <LiveMatchPage />
      </main>
    </div>
  )
}

export default App
