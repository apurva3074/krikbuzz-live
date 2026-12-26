# Krickbuzz client

React 19 + Vite + TypeScript (strict) + Tailwind CSS v4.

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Dev server; proxies `/api` and `/ws` (WebSocket) to the backend |
| `npm run build` | Type-check, then production build into `dist/` |
| `npm run preview` | Serve the production build |
| `npm run typecheck` | `tsc -b` |
| `npm run lint` | ESLint |
| `npm test` / `npm run test:watch` | Vitest (jsdom + React Testing Library) |

Start the backend first (`server/`, port 4000 by default), then `npm run dev`.

## Configuration

See [`.env.example`](.env.example) and `src/config/env.ts`. With nothing set, the
app uses relative URLs and the dev server proxies to `http://localhost:4000`
(override with `KRICKBUZZ_DEV_PROXY_TARGET`). `VITE_*` values are public.

## Layout

```text
src/
  app/          application composition (shell-level components)
  api/          HTTP client (http.ts), endpoint modules (*.api.ts), response types
  components/ui reusable presentational components
  config/       typed, validated environment configuration
  lib/          framework-independent helpers
  test/         Vitest setup
```

Feature code goes under `src/features/<feature>/` as features are built.
API modules call `httpClient` (`src/api/client.ts`); components never call `fetch` directly.
