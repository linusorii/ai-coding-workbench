/**
 * Session token storage + the app-wide "unauthorized" signal.
 *
 * Kept deliberately small: the HTTP client needs a token and a way to tell the
 * app that the token is dead. Auth UI (login form, route guard) plugs into the
 * same module later — that is D-03, not this file's job.
 *
 * Storage choice: `localStorage` so a refresh keeps the session. Note the
 * trade-off — it is readable by any script on the origin; if the backend can
 * issue httpOnly cookies, prefer those and delete this module's token path.
 */
const TOKEN_KEY = 'vantage-access-token';

type UnauthorizedListener = () => void;

const unauthorizedListeners = new Set<UnauthorizedListener>();

export function getAccessToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setAccessToken(token: string | null) {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* storage disabled — requests will simply go out unauthenticated */
  }
}

/**
 * Called by the HTTP client on any 401. Multiple listeners are supported so the
 * router guard, the toast layer and analytics can all react independently.
 */
export function onUnauthorized(listener: UnauthorizedListener): () => void {
  unauthorizedListeners.add(listener);
  return () => unauthorizedListeners.delete(listener);
}

export function notifyUnauthorized() {
  setAccessToken(null);
  unauthorizedListeners.forEach((fn) => fn());
}
