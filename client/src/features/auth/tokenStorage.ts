/**
 * The access token in browser localStorage (the architecture decision: a
 * bearer JWT valid for 24 hours, no refresh tokens, no cookies). Logout
 * only removes it. Framework independent; one shared instance below.
 *
 * - Storage failures (disabled storage, private mode, quota) never throw:
 *   reads return null and writes are kept in memory for this page.
 * - Other tabs: a change of the key there is reported to subscribers (the
 *   browser's `storage` event), so logging out in one tab logs out the others.
 */

export const TOKEN_STORAGE_KEY = 'krickbuzz.accessToken'

export interface TokenStore {
  get(): string | null
  set(token: string): void
  clear(): void
  /** Called after every change, from this tab or another one. */
  subscribe(listener: () => void): () => void
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

export interface TokenStoreOptions {
  storage?: StorageLike | null
  /** Where `storage` events arrive (window); null to ignore other tabs. */
  events?: Pick<Window, 'addEventListener'> | null
}

function defaultStorage(): StorageLike | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage
  } catch {
    return null
  }
}

export function createTokenStore(options: TokenStoreOptions = {}): TokenStore {
  const storage = options.storage === undefined ? defaultStorage() : options.storage
  const listeners = new Set<() => void>()
  /** Used only when storage is unavailable or failing. */
  let memory: string | null = null

  const emit = () => {
    for (const listener of [...listeners]) listener()
  }

  const read = (): string | null => {
    if (storage === null) return memory
    try {
      const value = storage.getItem(TOKEN_STORAGE_KEY)
      return value === null || value === '' ? memory : value
    } catch {
      return memory
    }
  }

  const events = options.events === undefined ? (typeof window === 'undefined' ? null : window) : options.events
  events?.addEventListener('storage', (event: StorageEvent) => {
    if (event.key === TOKEN_STORAGE_KEY || event.key === null) emit()
  })

  return {
    get: read,
    set(token) {
      memory = null
      try {
        if (storage === null) throw new Error('no storage')
        storage.setItem(TOKEN_STORAGE_KEY, token)
      } catch {
        memory = token
      }
      emit()
    },
    clear() {
      memory = null
      try {
        storage?.removeItem(TOKEN_STORAGE_KEY)
      } catch {
        // Nothing stored that could be removed.
      }
      emit()
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}

/** The application's token store (localStorage). */
export const tokenStore: TokenStore = createTokenStore()
