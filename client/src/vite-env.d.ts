/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** See src/config/env.ts. Public: never a secret. */
  readonly VITE_API_BASE_URL?: string
  /** See src/config/env.ts. Public: never a secret. */
  readonly VITE_WS_BASE_URL?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
