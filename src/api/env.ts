/**
 * Environment contract for the data layer.
 *
 * Defaults are chosen so `npm run dev` works with zero setup:
 *   - no base URL  → relative `/api` (pair with a Vite proxy for a local backend)
 *   - no mock flag → mock adapter, so the demo keeps running without a server
 *
 * Point it at a real backend with:
 *   VITE_USE_MOCK=false VITE_API_BASE_URL=https://api.example.com
 */
const rawBaseUrl = import.meta.env.VITE_API_BASE_URL?.trim() || '/api';

export const API_BASE_URL = rawBaseUrl.replace(/\/+$/, '');

/** Mock adapter is the default; `VITE_USE_MOCK=false` switches to real HTTP. */
export const USE_MOCK_API = import.meta.env.VITE_USE_MOCK !== 'false';

/** Per-request ceiling. Long enough for a slow cold start, short enough to fail visibly. */
export const REQUEST_TIMEOUT_MS = 15_000;
