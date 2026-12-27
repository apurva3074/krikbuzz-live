import { appConfig } from '../config/env'
import { tokenStore } from '../features/auth/tokenStorage'
import { createHttpClient } from './http'

/**
 * The application's HTTP client, bound to the configured API base URL. It
 * sends the stored access token (if any) as a Bearer token; public endpoints
 * ignore it. A 401 UNAUTHENTICATED for a request that carried the token
 * means the token is expired or no longer valid: it is removed (the AuthStore
 * then becomes anonymous). Nothing is retried.
 */
export const httpClient = createHttpClient({
  baseUrl: appConfig.apiBaseUrl,
  getToken: () => tokenStore.get(),
  onUnauthorized: (token, code) => {
    if (code === 'UNAUTHENTICATED' && tokenStore.get() === token) tokenStore.clear()
  },
})
