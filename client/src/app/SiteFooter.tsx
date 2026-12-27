import type { MouseEvent, ReactNode } from 'react'
import { HOME_SECTIONS } from '../features/home/homeSections'
import { useAuth } from '../features/auth/useAuth'
import { HOME_HASH, MATCHES_HASH, destinationHash, loginHash, navigate, routeDestination, signupHash, useRoute } from './navigation'

const linkClass =
  'inline-flex min-h-11 items-center text-body leading-[1.3] text-kb-mute2 no-underline hover:text-kb-yellow hover:underline hover:underline-offset-4 focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-kb-yellow'

/** Scroll to a Home section, going Home first from another page. */
function scrollToSection(id: string, onHome: boolean) {
  return (event: MouseEvent) => {
    event.preventDefault()
    const scroll = () => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    if (onHome) {
      scroll()
    } else {
      navigate(HOME_HASH)
      // Wait for Home to render before scrolling to it.
      requestAnimationFrame(() => requestAnimationFrame(scroll))
    }
  }
}

function Column({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex flex-col">
      <h2 className="mb-1.5 font-display text-footer-title leading-[1.2] font-bold text-white">{title}</h2>
      {children}
    </div>
  )
}

/**
 * The site footer (claudedesigns/Home, desktop-html/Footer.dc.html): a
 * tagline, the page links in columns, a bottom row and the big wordmark.
 */
export function SiteFooter() {
  const route = useRoute()
  const current = routeDestination(route)
  const onHome = route.page === 'home'
  const { state } = useAuth()
  const signedIn = state.status === 'authenticated'

  return (
    <footer className="overflow-hidden bg-kb-night font-body text-body leading-normal text-white">
      <div className="mx-auto max-w-[1440px] px-[clamp(16px,2.5vw,32px)] pt-[clamp(44px,5.4vw,68px)]">
        <div className="flex flex-wrap gap-x-[clamp(32px,6vw,80px)] gap-y-10">
          <div className="flex flex-[1_1_280px] flex-col items-start gap-5">
            <p className="font-display text-tagline leading-none font-bold">
              Live cricket,{' '}
              <br />
              ball by ball.{' '}
              <br />
              Free to watch.
            </p>
            {!signedIn && !onHome && (
              <a
                href={signupHash(current)}
                className="inline-flex min-h-[52px] items-center rounded-md bg-kb-yellow px-6 text-body font-bold text-kb-ink hover:bg-kb-yellow-hover"
              >
                Create a free account
              </a>
            )}
          </div>

          <nav aria-label="Footer" className="grid min-w-0 flex-[2_1_320px] grid-cols-[repeat(auto-fit,minmax(min(150px,100%),1fr))] gap-x-6 gap-y-8">
            <Column title="Matches">
              <a href={HOME_HASH} onClick={scrollToSection(HOME_SECTIONS.live, onHome)} className={linkClass}>
                Live now
              </a>
              <a href={HOME_HASH} onClick={scrollToSection(HOME_SECTIONS.upcoming, onHome)} className={linkClass}>
                Coming up
              </a>
              <a href={HOME_HASH} onClick={scrollToSection(HOME_SECTIONS.results, onHome)} className={linkClass}>
                Results
              </a>
            </Column>
            <Column title="Match Centre">
              <a href={MATCHES_HASH} className={linkClass}>
                Ball by ball
              </a>
              <a href={destinationHash('/predictions')} className={linkClass}>
                Predictions
              </a>
              <a href={MATCHES_HASH} className={linkClass}>
                Ask the Match
              </a>
              <a href={destinationHash('/leaderboard')} className={linkClass}>
                Leaderboard
              </a>
              <a href={destinationHash('/chat')} className={linkClass}>
                Chat
              </a>
            </Column>
            <Column title="Account">
              {signedIn ? (
                <>
                  <a href={destinationHash('/profile')} className={linkClass}>
                    Profile
                  </a>
                  <a href={destinationHash('/profile')} className={linkClass}>
                    Prediction record
                  </a>
                </>
              ) : (
                <>
                  <a href={loginHash(current)} className={linkClass}>
                    Log in
                  </a>
                  <a href={signupHash(current)} className={linkClass}>
                    Sign up
                  </a>
                </>
              )}
            </Column>
          </nav>
        </div>

        <div className="mt-[clamp(32px,4vw,48px)] flex flex-wrap items-center justify-between gap-x-7 gap-y-1.5 border-t border-[#3a5548] py-3 text-base text-kb-mute2">
          <span>© 2026 Krickbuzz</span>
          <button
            type="button"
            onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
            className="inline-flex min-h-11 cursor-pointer items-center font-semibold text-white hover:text-kb-yellow hover:underline hover:underline-offset-4"
          >
            Back to top
          </button>
        </div>

        <div aria-hidden="true" className="mt-3.5 -ml-[0.02em] pb-[0.1em] text-wordmark leading-[0.8] font-bold tracking-[-0.02em] whitespace-nowrap">
          Krick<span className="text-kb-online">buzz</span>
        </div>
      </div>
    </footer>
  )
}
