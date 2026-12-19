import { API_BASE_URL, REQUEST_TIMEOUT_MS } from './env';
import { getAccessToken, notifyUnauthorized } from './session';

/**
 * The single HTTP entry point for the app. One function, one error type —
 * pages never touch `fetch`, so timeout / auth / error-taxonomy behaviour
 * cannot drift between features.
 *
 * Error contract:
 *   status 0     → network failure or timeout (`code`: 'network' | 'timeout')
 *   status 4xx   → caller error, never retried by the query client
 *   status 5xx   → server error, retried a bounded number of times
 *   status 401   → also fires `notifyUnauthorized()` so the shell can react
 */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(message: string, opts: { status: number; code: string; details?: unknown }) {
    super(message);
    this.name = 'ApiError';
    this.status = opts.status;
    this.code = opts.code;
    this.details = opts.details;
  }

  /** True when the request never reached the server (retryable). */
  get isTransportFailure(): boolean {
    return this.status === 0;
  }
}

export interface RequestOptions extends Omit<RequestInit, 'body'> {
  /** Serialized as JSON; omit for GET/DELETE. */
  body?: unknown;
  /** Appended as a query string, `undefined` values are dropped. */
  query?: Record<string, string | number | boolean | undefined | null>;
  timeoutMs?: number;
  /**
   * Expected success payload. Defaults to `json`: a 200 that is not JSON is a
   * hard error, because an SPA/proxy fallback page masquerading as a success
   * response is far worse than a visible failure.
   */
  responseType?: 'json' | 'text' | 'blob';
}

function buildUrl(path: string, query?: RequestOptions['query']): string {
  const url = `${API_BASE_URL}${path.startsWith('/') ? path : `/${path}`}`;
  if (!query) return url;

  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null) params.set(key, String(value));
  }
  const qs = params.toString();
  return qs ? `${url}?${qs}` : url;
}

function combineSignals(timeoutMs: number, external?: AbortSignal | null): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  // AbortSignal.any exists in every browser Vite 7 targets; the fallback keeps
  // the client usable in odd embedded webviews.
  return external && 'any' in AbortSignal ? AbortSignal.any([timeout, external]) : timeout;
}

async function parseError(response: Response): Promise<ApiError> {
  let message = `Request failed with status ${response.status}`;
  let code = `http_${response.status}`;
  let details: unknown;

  try {
    const payload = (await response.json()) as { message?: string; code?: string; details?: unknown };
    if (payload?.message) message = payload.message;
    if (payload?.code) code = payload.code;
    details = payload?.details ?? payload;
  } catch {
    /* non-JSON error body — keep the status-derived message */
  }

  return new ApiError(message, { status: response.status, code, details });
}

export async function apiRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const {
    body,
    query,
    timeoutMs = REQUEST_TIMEOUT_MS,
    headers,
    signal,
    responseType = 'json',
    ...rest
  } = options;

  const requestHeaders = new Headers(headers);
  if (body !== undefined && !requestHeaders.has('Content-Type')) {
    requestHeaders.set('Content-Type', 'application/json');
  }
  const token = getAccessToken();
  if (token) requestHeaders.set('Authorization', `Bearer ${token}`);

  let response: Response;
  try {
    response = await fetch(buildUrl(path, query), {
      ...rest,
      headers: requestHeaders,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: combineSignals(timeoutMs, signal),
    });
  } catch (error) {
    const timedOut = error instanceof DOMException && error.name === 'TimeoutError';
    throw new ApiError(timedOut ? `Request to ${path} timed out` : `Cannot reach ${path}`, {
      status: 0,
      code: timedOut ? 'timeout' : 'network',
      details: error,
    });
  }

  if (response.status === 401) {
    notifyUnauthorized();
    throw await parseError(response);
  }

  if (!response.ok) throw await parseError(response);

  if (response.status === 204) return undefined as T;

  const contentType = response.headers.get('Content-Type') ?? '';

  if (responseType === 'blob') return (await response.blob()) as unknown as T;
  if (responseType === 'text') return (await response.text()) as unknown as T;

  if (!contentType.includes('application/json')) {
    throw new ApiError(`Expected JSON from ${path} but received ${contentType || 'no content type'}`, {
      status: response.status,
      code: 'invalid_content_type',
    });
  }

  return (await response.json()) as T;
}
