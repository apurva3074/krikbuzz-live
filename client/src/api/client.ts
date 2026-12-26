import { appConfig } from '../config/env'
import { createHttpClient } from './http'

/** The application's HTTP client, bound to the configured API base URL. */
export const httpClient = createHttpClient({ baseUrl: appConfig.apiBaseUrl })
