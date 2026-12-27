import { type ReactNode, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { AuthContext, type AuthContextValue } from './authContext'
import { AuthStore } from './authStore'
import { tokenStore } from './tokenStorage'

export interface AuthProviderProps {
  children: ReactNode
  /** Injectable for tests; defaults to a store on the real API and localStorage. */
  store?: AuthStore
}

const defaultStore = () => new AuthStore({ tokens: tokenStore })

/**
 * Provides useAuth(). Starts the store once (reading the stored token and
 * checking it) and never renders anything of its own, so the rest of the
 * application, the public live match included, renders immediately whatever
 * the authentication state.
 */
export function AuthProvider({ children, store: injected }: AuthProviderProps) {
  const [store] = useState(() => injected ?? defaultStore())
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)

  useEffect(() => {
    store.start()
  }, [store])

  const value = useMemo<AuthContextValue>(
    () => ({
      state,
      login: (input) => store.login(input),
      signup: (input) => store.signup(input),
      logout: () => store.logout(),
      retry: () => store.retry(),
    }),
    [store, state],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}
