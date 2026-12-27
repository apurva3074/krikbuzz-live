import { afterEach, describe, expect, it, vi } from 'vitest'
import { createTokenStore, TOKEN_STORAGE_KEY } from './tokenStorage'

afterEach(() => window.localStorage.clear())

describe('token storage (localStorage)', () => {
  it('persists the token across store instances (a page reload) and clears it', () => {
    const first = createTokenStore({ storage: window.localStorage, events: null })
    first.set('a.b.c')
    expect(window.localStorage.getItem(TOKEN_STORAGE_KEY)).toBe('a.b.c')
    const afterReload = createTokenStore({ storage: window.localStorage, events: null })
    expect(afterReload.get()).toBe('a.b.c')
    afterReload.clear()
    expect(window.localStorage.getItem(TOKEN_STORAGE_KEY)).toBeNull()
    expect(first.get()).toBeNull()
  })

  it('notifies subscribers of every change', () => {
    const store = createTokenStore({ storage: window.localStorage, events: null })
    const listener = vi.fn()
    const unsubscribe = store.subscribe(listener)
    store.set('a.b.c')
    store.clear()
    unsubscribe()
    store.set('x.y.z')
    expect(listener).toHaveBeenCalledTimes(2)
  })

  it('reports changes made by another tab', () => {
    const store = createTokenStore({ storage: window.localStorage, events: window })
    const listener = vi.fn()
    store.subscribe(listener)
    window.dispatchEvent(new StorageEvent('storage', { key: TOKEN_STORAGE_KEY }))
    window.dispatchEvent(new StorageEvent('storage', { key: 'something-else' }))
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('never throws when storage fails: the token is kept in memory for the page', () => {
    const broken = {
      getItem: () => {
        throw new Error('denied')
      },
      setItem: () => {
        throw new Error('quota')
      },
      removeItem: () => {
        throw new Error('denied')
      },
    }
    const store = createTokenStore({ storage: broken, events: null })
    expect(store.get()).toBeNull()
    store.set('a.b.c')
    expect(store.get()).toBe('a.b.c')
    store.clear()
    expect(store.get()).toBeNull()
  })
})
