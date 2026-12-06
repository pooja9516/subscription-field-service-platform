/**
 * Thin fetch wrapper for the REST API.
 *  - Sends the bearer token, JSON bodies and optional extra headers.
 *  - Unwraps `{ data }` on success.
 *  - Turns the API's error shape `{ error: { code, message, details, requestId } }`
 *    into a typed ApiError, so screens can show the message and react to codes
 *    (e.g. 409 CONFLICT with currentVersion).
 *  - A network failure (offline) becomes ApiError with status 0.
 */

export const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL ?? '/api/v1').replace(/\/$/, '');

export interface FieldError {
  path?: string;
  location?: string;
  message: string;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
    readonly requestId?: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }

  get isNetworkError(): boolean {
    return this.status === 0;
  }

  /** Field-level validation messages, e.g. { email: 'must be a valid email' }. */
  get fieldErrors(): Record<string, string> {
    if (this.code !== 'VALIDATION_ERROR' || !Array.isArray(this.details)) return {};
    return Object.fromEntries((this.details as FieldError[]).map((d) => [d.path ?? '', d.message]));
  }
}

let accessToken: string | null = null;
let onUnauthorized: (() => void) | null = null;

export function setAccessToken(token: string | null): void {
  accessToken = token;
}

/** Called when the API says the session is no longer valid (401 on an authenticated call). */
export function setUnauthorizedHandler(handler: (() => void) | null): void {
  onUnauthorized = handler;
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  body?: unknown;
  query?: Record<string, string | number | boolean | undefined | null>;
  headers?: Record<string, string>;
}

export interface ApiResponse<T> {
  data: T;
  meta?: { page: number; pageSize: number; total: number };
  status: number;
  headers: Headers;
}

function buildUrl(path: string, query?: RequestOptions['query']): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== undefined && value !== null && value !== '') params.set(key, String(value));
  }
  const qs = params.toString();
  return `${API_BASE_URL}${path}${qs ? `?${qs}` : ''}`;
}

export async function apiRequest<T>(path: string, options: RequestOptions = {}): Promise<ApiResponse<T>> {
  const headers: Record<string, string> = { Accept: 'application/json', ...options.headers };
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;

  let response: Response;
  try {
    response = await fetch(buildUrl(path, options.query), {
      method: options.method ?? 'GET',
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : null,
    });
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', 'Cannot reach the server. Check your connection.');
  }

  const payload = (await response.json().catch(() => null)) as
    | { data?: T; meta?: ApiResponse<T>['meta']; error?: { code: string; message: string; details?: unknown; requestId?: string } }
    | null;

  if (!response.ok) {
    const err = payload?.error;
    if (response.status === 401 && accessToken) onUnauthorized?.();
    throw new ApiError(response.status, err?.code ?? 'HTTP_ERROR', err?.message ?? `Request failed (${response.status})`, err?.details, err?.requestId);
  }
  return { data: payload?.data as T, ...(payload?.meta ? { meta: payload.meta } : {}), status: response.status, headers: response.headers };
}

export const api = {
  get: async <T>(path: string, query?: RequestOptions['query']) => (await apiRequest<T>(path, { query })).data,
  page: async <T>(path: string, query?: RequestOptions['query']) => {
    const res = await apiRequest<T[]>(path, { query });
    return { data: res.data, meta: res.meta ?? { page: 1, pageSize: res.data.length, total: res.data.length } };
  },
  post: async <T>(path: string, body?: unknown, headers?: Record<string, string>) =>
    (await apiRequest<T>(path, { method: 'POST', body: body ?? {}, ...(headers ? { headers } : {}) })).data,
  patch: async <T>(path: string, body: unknown) => (await apiRequest<T>(path, { method: 'PATCH', body })).data,
  delete: async <T>(path: string) => (await apiRequest<T>(path, { method: 'DELETE' })).data,
};

/** Random, URL-safe key for Idempotency-Key headers and offline updates. */
export function newIdempotencyKey(prefix = 'k'): string {
  return `${prefix}-${crypto.randomUUID()}`;
}
