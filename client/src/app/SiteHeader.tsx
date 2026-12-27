import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { HeaderAuth } from "../features/auth/components/HeaderAuth";
import { useAuth } from "../features/auth/useAuth";
import {
  type Destination,
  type NavDestination,
  destinationHash,
  loginHash,
  navSection,
  routeDestination,
  signupHash,
  useRoute,
} from "./navigation";

interface NavItem {
  label: string;
  destination: NavDestination;
  /** A short note beside the item in the menu, e.g. "Live". */
  tag?: string;
  /** Shown only to admins (the page and the API check the role themselves). */
  adminOnly?: boolean;
}

const NAV_ITEMS: readonly NavItem[] = [
  { label: "Home", destination: "/" },
  { label: "Match Centre", destination: "/matches", tag: "Live" },
  { label: "Leaderboard", destination: "/leaderboard" },
  { label: "Profile", destination: "/profile" },
  { label: "Admin", destination: "/admin", adminOnly: true },
];

function useNavItems(): readonly NavItem[] {
  const { state } = useAuth();
  const admin = state.status === "authenticated" && state.user.role === "ADMIN";
  return NAV_ITEMS.filter((item) => admin || !item.adminOnly);
}

const focusRing =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400";

/**
 * The site header: a translucent black floating pill with the logo on the
 * left, and on the right a profile button and a white round button that
 * opens the full menu (every page link) as a panel from the right.
 */
export function SiteHeader() {
  const current = routeDestination(useRoute());
  const [menuOpen, setMenuOpen] = useState(false);
  const menuButtonRef = useRef<HTMLButtonElement>(null);

  const closeMenu = useCallback(() => {
    setMenuOpen(false);
    menuButtonRef.current?.focus();
  }, [setMenuOpen]);

  return (
    <header className="sticky top-0 z-30 px-3 pt-3 sm:px-4 sm:pt-4">
      <div className="mx-auto flex h-14 w-full max-w-6xl items-center justify-between gap-3 rounded-full border border-white/10 bg-black/60 pr-2 pl-5 text-white shadow-[0_8px_32px_rgba(0,0,0,0.35)] backdrop-blur-xl lg:pl-6">
        <h1 className="text-logo font-bold tracking-tight">
          <a href={destinationHash("/")} className={`rounded-sm ${focusRing}`}>
            Krick<span className="text-emerald-400">buzz</span>
          </a>
        </h1>

        <div className="flex items-center gap-2">
          <HeaderAuth />
          <button
            ref={menuButtonRef}
            type="button"
            onClick={() => setMenuOpen(true)}
            aria-haspopup="dialog"
            aria-expanded={menuOpen}
            aria-label="Open menu"
            className={`flex size-10 shrink-0 items-center justify-center rounded-full bg-white text-black transition-colors hover:bg-neutral-200 ${focusRing}`}
          >
            <DotsIcon />
          </button>
        </div>
      </div>

      {menuOpen && <MenuPanel current={current} onClose={closeMenu} />}
    </header>
  );
}

function MenuPanel({
  current,
  onClose,
}: {
  current: Destination;
  onClose: () => void;
}) {
  const { state, logout } = useAuth();
  const items = useNavItems();
  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    closeRef.current?.focus();
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  /** Keep Tab inside the panel while it is open. */
  const trapFocus = (event: ReactKeyboardEvent) => {
    if (event.key !== "Tab" || !panelRef.current) return;
    const focusable = panelRef.current.querySelectorAll<HTMLElement>(
      "a[href], button:not([disabled])",
    );
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (!first || !last) return;
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  const authenticated = state.status === "authenticated";

  return (
    <div className="fixed inset-0 z-50">
      <div
        aria-hidden="true"
        onClick={onClose}
        className="absolute inset-0 bg-black/40 motion-safe:animate-[fade-in_200ms_ease-out] sm:bg-black/60 sm:backdrop-blur-[2px]"
      />

      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="site-menu-title"
        onKeyDown={trapFocus}
        className="absolute inset-x-3 top-[76px] flex max-h-[calc(100dvh-88px)] flex-col overflow-y-auto rounded-[20px] bg-kb-ink p-3 text-white shadow-[0_16px_40px_rgba(0,0,0,0.3)] motion-safe:animate-[fade-in_160ms_ease-out] sm:inset-x-auto sm:inset-y-0 sm:right-0 sm:max-h-none sm:w-full sm:max-w-lg sm:rounded-none sm:rounded-l-3xl sm:bg-slate-50 sm:p-8 sm:text-slate-950 sm:shadow-2xl sm:motion-safe:animate-[slide-in_280ms_cubic-bezier(0.22,1,0.36,1)]"
      >
        <div className="flex items-center justify-between gap-3 max-sm:absolute max-sm:top-2 max-sm:right-2">
          <h2
            id="site-menu-title"
            className="font-display text-card-title font-bold max-sm:sr-only"
          >
            Menu
          </h2>
          <div className="flex items-center gap-2">
            <div className="flex items-center gap-2 max-sm:hidden">
              {authenticated ? (
                <button
                  type="button"
                  onClick={logout}
                  className={`rounded-full px-4 py-2.5 text-base font-medium hover:bg-slate-200 ${focusRing}`}
                >
                  Log out
                </button>
              ) : (
                <>
                  <a
                    href={loginHash(current)}
                    onClick={onClose}
                    className={`rounded-full px-4 py-2.5 text-base font-medium hover:bg-slate-200 ${focusRing}`}
                  >
                    Log in
                  </a>
                  <a
                    href={signupHash(current)}
                    onClick={onClose}
                    className={`rounded-full bg-slate-950 px-5 py-2.5 text-base font-semibold text-white hover:bg-emerald-600 ${focusRing}`}
                  >
                    Join free
                  </a>
                </>
              )}
            </div>
            <button
              ref={closeRef}
              type="button"
              onClick={onClose}
              aria-label="Close menu"
              className={`flex size-10 items-center justify-center rounded-full text-white hover:bg-white/10 sm:size-12 sm:text-current sm:hover:bg-slate-200 ${focusRing}`}
            >
              <CloseIcon />
            </button>
          </div>
        </div>

        {authenticated && (
          <p className="mt-2 px-3 pr-12 text-label text-white/60 sm:px-0 sm:pr-0 sm:text-slate-500">
            Signed in as {state.user.name}
          </p>
        )}

        <nav aria-label="Menu" className="sm:mt-10">
          <p className="font-display text-drawer-title font-bold text-slate-500 max-sm:sr-only">
            Explore
          </p>
          <ul className="flex flex-col sm:mt-3 sm:gap-1">
            {items.map((item) => (
              <li
                key={item.destination}
                className="border-b border-white/12 last:border-b-0 sm:border-b-0"
              >
                <a
                  href={destinationHash(item.destination)}
                  onClick={onClose}
                  aria-current={
                    navSection(current) === item.destination
                      ? "page"
                      : undefined
                  }
                  className={`flex items-start gap-2 rounded-md p-3 font-display text-2xl font-bold hover:text-kb-online aria-[current=page]:text-kb-online sm:inline-flex sm:p-0 sm:py-1 sm:text-drawer-link sm:hover:text-emerald-600 sm:aria-[current=page]:text-emerald-600 ${focusRing}`}
                >
                  {item.label}
                  {item.tag && (
                    <span className="mt-1 text-tag font-semibold text-kb-online sm:text-emerald-600">
                      {item.tag}
                    </span>
                  )}
                </a>
              </li>
            ))}
          </ul>
        </nav>

        {/* Phones: one call to action under the links, as in the mobile design. */}
        <div className="mt-2 sm:hidden">
          {authenticated ? (
            <button
              type="button"
              onClick={logout}
              className={`flex h-12 w-full items-center justify-center rounded-[10px] border border-white/25 font-bold hover:bg-white/10 ${focusRing}`}
            >
              Log out
            </button>
          ) : (
            <a
              href={signupHash(current)}
              onClick={onClose}
              className={`flex h-12 w-full items-center justify-center rounded-[10px] bg-kb-online font-bold text-kb-ink hover:bg-[#7de2aa] ${focusRing}`}
            >
              Create a free account
            </a>
          )}
        </div>

        <div className="mt-auto grid grid-cols-2 gap-6 pt-12 text-label max-sm:hidden">
          <div>
            <p className="font-display text-drawer-title font-bold text-slate-500">
              Account
            </p>
            <ul className="mt-3 flex flex-col gap-2 text-base">
              {authenticated ? (
                <li>
                  <button
                    type="button"
                    onClick={logout}
                    className={`rounded-sm hover:text-emerald-600 ${focusRing}`}
                  >
                    Log out
                  </button>
                </li>
              ) : (
                <>
                  <li>
                    <a
                      href={loginHash(current)}
                      onClick={onClose}
                      className={`rounded-sm hover:text-emerald-600 ${focusRing}`}
                    >
                      Log in
                    </a>
                  </li>
                  <li>
                    <a
                      href={signupHash(current)}
                      onClick={onClose}
                      className={`rounded-sm hover:text-emerald-600 ${focusRing}`}
                    >
                      Create an account
                    </a>
                  </li>
                </>
              )}
            </ul>
          </div>
          <div>
            <p className="font-display text-drawer-title font-bold text-slate-500">
              Krickbuzz
            </p>
            <p className="mt-3 text-base text-slate-700">
              Real-time cricket, ball by ball. Free to watch.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}

function DotsIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className="size-5"
      fill="currentColor"
    >
      {[5, 12, 19].flatMap((y) =>
        [5, 12, 19].map((x) => (
          <circle key={`${x}-${y}`} cx={x} cy={y} r="1.8" />
        )),
      )}
    </svg>
  );
}

function CloseIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className="size-6"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
    >
      <path d="M6 6l12 12M18 6L6 18" />
    </svg>
  );
}
