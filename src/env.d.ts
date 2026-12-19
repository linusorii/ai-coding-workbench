/// <reference types="vite/client" />

/**
 * Typed view of the Vite env vars this app reads. Everything optional: the app
 * must boot with zero configuration (mock API + relative /api base).
 */
interface ImportMetaEnv {
  /** Absolute or relative API origin, e.g. `https://api.acme.test` or `/api`. */
  readonly VITE_API_BASE_URL?: string
  /** Set to the literal string `false` to talk to a real backend instead of the mock adapter. */
  readonly VITE_USE_MOCK?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
