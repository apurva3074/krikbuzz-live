/** `GET /api/health` (server/src/modules/health/health.routes.ts): always 200 `{ "status": "ok" }`. */
export interface HealthResponse {
  status: 'ok'
}
