import { useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { HeaderAuth } from '../features/auth/components/HeaderAuth'
import { useAuth } from '../features/auth/useAuth'
import { BackendStatus, type BackendStatusProps } from './BackendStatus'
import { type Destination, type NavDestination, destinationHash, loginHash, navSection, routeDestination, signupHash, useRoute } from './navigation'

interface NavItem {
  label: string
  destination: NavDestination
  /** A short note beside the item in the menu, e.g. "Live". */
  tag?: string
  /** Shown only to admins (the page and the API check the role themselves). */
  adminOnly?: boolean
}

const NAV_ITEMS: readonly NavItem[] = [
  { label: 'Home', destination: '/' },
  { label: 'Match Centre', destination: '/matches', tag: 'Live' },
  { label: 'Leaderboard', destination: '/leaderboard' },
  { label: 'Profile', destination: '/profile' },
  { label: 'Admin', destination: '/admin', adminOnly: true },
]

function useNavItems(): readonly NavItem[] {
  const { state } = useAuth()
  const admin = state.status === 'authenticated' && state.user.role === 'ADMIN'
  return NAV_ITEMS.filter((item) => admin || !item.adminOnly)
}

const focusRing = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400'

/**
 * The site header: a floating pill with the main links on the left, the
 * logo in the middle and the account actions on the right, plus a round
 * button that opens the full menu as a panel from the right.
 */
export function SiteHeader({ checkHealth }: Pick<BackendStatusProps, 'checkHealth'> = {}) {
  const current = routeDestination(useRoute())
  const [menuOpen, setMenuOpen] = useState(false)
  const menuButtonRef = useRef<HTMLButtonElement>(null)

  const closeMenu = useCallback(() => {
    setMenuOpen(false)
    menuButtonRef.current?.focus()
  }, [setMenuOpen])
  const items = useNavItems()

  return (
    <header className="sticky top-0 z-30 px-3 pt-3 sm:px-4 sm:pt-4">
      <div className="mx-auto flex w-full max-w-6xl items-center gap-2 sm:gap-3">
        <div className="flex h-14 flex-1 items-center justify-between gap-3 rounded-full border border-slate-800/80 bg-slate-950/85 pr-2 pl-5 shadow-lg shadow-black/30 backdrop-blur-md lg:grid lg:grid-cols-[1fr_auto_1fr] lg:pl-6">
          <nav aria-label="Main" className="hidden items-center gap-1 lg:flex">
            {items.slice(1).map((item) => (
              <a
                key={item.destination}
                href={destinationHash(item.destination)}
                aria-current={navSection(current) === item.destination ? 'page' : undefined}
                className={`relative rounded-full px-3 py-1.5 text-sm font-medium text-slate-300 hover:text-white aria-[current=page]:text-white ${focusRing}`}
              >
                {item.label}
                {item.tag && <span className="absolute -top-1.5 right-0 text-[10px] font-semibold text-emerald-400">{item.tag}</span>}
              </a>
            ))}
          </nav>

          <h1 className="text-xl font-bold tracking-tight lg:justify-self-center lg:text-2xl">
            <a href={destinationHash('/')} className={`rounded-sm ${focusRing}`}>
              Krick<span className="text-emerald-400">buzz</span>
            </a>
          </h1>

          <div className="flex items-center justify-end gap-2">
            <BackendStatus compact checkHealth={checkHealth} />
            <div className="hidden sm:block">
              <HeaderAuth />
            </div>
          </div>
        </div>

        <button
          ref={menuButtonRef}
          type="button"
          onClick={() => setMenuOpen(true)}
          aria-haspopup="dialog"
          aria-expanded={menuOpen}
          aria-label="Open menu"
          className={`flex size-14 shrink-0 items-center justify-center rounded-full border border-slate-800/80 bg-slate-950/85 text-white shadow-lg shadow-black/30 backdrop-blur-md hover:bg-slate-900 ${focusRing}`}
        >
          <DotsIcon />
        </button>
      </div>

      {menuOpen && <MenuPanel current={current} onClose={closeMenu} />}
    </header>
  )
}

function MenuPanel({ current, onClose }: { current: Destination; onClose: () => void }) {
  const { state, logout } = useAuth()
  const items = useNavItems()
  const panelRef = useRef<HTMLDivElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    closeRef.current?.focus()
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => {
      document.body.style.overflow = previousOverflow
      window.removeEventListener('keydown', onKey)
    }
  }, [onClose])

  /** Keep Tab inside the panel while it is open. */
  const trapFocus = (event: ReactKeyboardEvent) => {
    if (event.key !== 'Tab' || !panelRef.current) return
    const focusable = panelRef.current.querySelectorAll<HTMLElement>('a[href], button:not([disabled])')
    const first = focusable[0]
    const last = focusable[focusable.length - 1]
    if (!first || !last) return
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault()
      last.focus()
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault()
      first.focus()
    }
  }

  const authenticated = state.status === 'authenticated'

  return (
    <div className="fixed inset-0 z-50">
      <div aria-hidden="true" onClick={onClose} className="absolute inset-0 bg-black/60 backdrop-blur-[2px] motion-safe:animate-[fade-in_200ms_ease-out]" />

      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="site-menu-title"
        onKeyDown={trapFocus}
        className="absolute inset-y-0 right-0 flex w-full max-w-lg flex-col overflow-y-auto bg-slate-50 p-6 text-slate-950 shadow-2xl sm:rounded-l-3xl sm:p-8 motion-safe:animate-[slide-in_280ms_cubic-bezier(0.22,1,0.36,1)]"
      >
        <div className="flex items-center justify-between gap-3">
          <h2 id="site-menu-title" className="text-3xl font-medium tracking-tight sm:text-4xl">
            Menu
          </h2>
          <div className="flex items-center gap-2">
            {authenticated ? (
              <button type="button" onClick={logout} className={`rounded-full px-4 py-2.5 text-base font-medium hover:bg-slate-200 ${focusRing}`}>
                Log out
              </button>
            ) : (
              <>
                <a href={loginHash(current)} onClick={onClose} className={`rounded-full px-4 py-2.5 text-base font-medium hover:bg-slate-200 ${focusRing}`}>
                  Log in
                </a>
                <a href={signupHash(current)} onClick={onClose} className={`rounded-full bg-slate-950 px-5 py-2.5 text-base font-semibold text-white hover:bg-emerald-600 ${focusRing}`}>
                  Join free
                </a>
              </>
            )}
            <button ref={closeRef} type="button" onClick={onClose} aria-label="Close menu" className={`flex size-12 items-center justify-center rounded-full hover:bg-slate-200 ${focusRing}`}>
              <CloseIcon />
            </button>
          </div>
        </div>

        {authenticated && <p className="mt-2 text-sm text-slate-500">Signed in as {state.user.name}</p>}

        <nav aria-label="Menu" className="mt-10">
          <p className="text-sm text-slate-500">Explore</p>
          <ul className="mt-3 flex flex-col gap-1">
            {items.map((item) => (
              <li key={item.destination}>
                <a
                  href={destinationHash(item.destination)}
                  onClick={onClose}
                  aria-current={navSection(current) === item.destination ? 'page' : undefined}
                  className={`inline-flex items-start gap-2 rounded-md py-1 text-4xl font-medium tracking-tight hover:text-emerald-600 aria-[current=page]:text-emerald-600 sm:text-5xl ${focusRing}`}
                >
                  {item.label}
                  {item.tag && <span className="mt-1 text-xs font-semibold text-emerald-600">{item.tag}</span>}
                </a>
              </li>
            ))}
          </ul>
        </nav>

        <div className="mt-auto grid grid-cols-2 gap-6 pt-12 text-sm">
          <div>
            <p className="text-slate-500">Account</p>
            <ul className="mt-3 flex flex-col gap-2 text-base">
              {authenticated ? (
                <li>
                  <button type="button" onClick={logout} className={`rounded-sm hover:text-emerald-600 ${focusRing}`}>
                    Log out
                  </button>
                </li>
              ) : (
                <>
                  <li>
                    <a href={loginHash(current)} onClick={onClose} className={`rounded-sm hover:text-emerald-600 ${focusRing}`}>
                      Log in
                    </a>
                  </li>
                  <li>
                    <a href={signupHash(current)} onClick={onClose} className={`rounded-sm hover:text-emerald-600 ${focusRing}`}>
                      Create an account
                    </a>
                  </li>
                </>
              )}
            </ul>
          </div>
          <div>
            <p className="text-slate-500">Krickbuzz</p>
            <p className="mt-3 text-base text-slate-700">Real-time cricket, ball by ball. Free to watch.</p>
          </div>
        </div>
      </div>
    </div>
  )
}

function DotsIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" className="size-6" fill="currentColor">
      {[5, 12, 19].flatMap((y) => [5, 12, 19].map((x) => <circle key={`${x}-${y}`} cx={x} cy={y} r="1.8" />))}
    </svg>
  )
}

function CloseIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" className="size-6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
      <path d="M6 6l12 12M18 6L6 18" />
    </svg>
  )
}
