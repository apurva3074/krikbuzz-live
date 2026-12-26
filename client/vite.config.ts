/// <reference types="vitest/config" />
import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

/**
 * Backend the dev server proxies /api and /ws to. 4000 is the server's
 * default PORT (server/src/config/env.schema.ts). Not VITE_-prefixed, so it
 * is only read here and never reaches the browser bundle.
 */
const DEFAULT_DEV_PROXY_TARGET = 'http://localhost:4000'

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  const proxyTarget = env.KRICKBUZZ_DEV_PROXY_TARGET || DEFAULT_DEV_PROXY_TARGET

  return {
    plugins: [react(), tailwindcss()],
    server: {
      proxy: {
        // REST API. The Host header is left alone so the backend sees the
        // same request a same-origin deployment would.
        '/api': { target: proxyTarget },
        // Live WebSocket (/ws?matchId=...). The browser's Origin header is
        // forwarded unchanged; outside production the backend accepts
        // localhost origins (see docs/realtime.md).
        '/ws': { target: proxyTarget, ws: true },
      },
    },
    test: {
      environment: 'jsdom',
      setupFiles: ['./src/test/setup.ts'],
      include: ['src/**/*.test.{ts,tsx}'],
      restoreMocks: true,
      unstubGlobals: true,
    },
  }
})
