import { httpClient } from './client'
import { isRecord, type HttpClient } from './http'
import type { HealthResponse } from './types/health'

export function parseHealthResponse(data: unknown): HealthResponse {
  if (isRecord(data) && data.status === 'ok') return { status: 'ok' }
  throw new Error('expected { "status": "ok" }')
}

/** `GET /api/health`. Rejects with an ApiError when the backend is unreachable or unhealthy. */
export function getHealth(options: { signal?: AbortSignal } = {}, client: HttpClient = httpClient): Promise<HealthResponse> {
  return client.get('/api/health', parseHealthResponse, options)
}
