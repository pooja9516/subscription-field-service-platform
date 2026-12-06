import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, api, setAccessToken, setUnauthorizedHandler } from './client';

function mockFetch(status: number, body: unknown) {
  const fn = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));
  vi.stubGlobal('fetch', fn);
  return fn;
}

afterEach(() => {
  vi.unstubAllGlobals();
  setAccessToken(null);
  setUnauthorizedHandler(null);
});

describe('api client', () => {
  it('unwraps { data } and sends the bearer token and extra headers', async () => {
    const fetchFn = mockFetch(201, { data: { id: 'p1' } });
    setAccessToken('token-123');

    const result = await api.post<{ id: string }>('/invoices/abc/payments', {}, { 'Idempotency-Key': 'pay-12345678' });

    expect(result).toEqual({ id: 'p1' });
    const [url, init] = fetchFn.mock.calls[0]!;
    expect(url).toBe('/api/v1/invoices/abc/payments');
    expect(init?.method).toBe('POST');
    expect(init?.headers).toMatchObject({ Authorization: 'Bearer token-123', 'Idempotency-Key': 'pay-12345678', 'Content-Type': 'application/json' });
  });

  it('builds query strings and skips empty values', async () => {
    const fetchFn = mockFetch(200, { data: [], meta: { page: 2, pageSize: 20, total: 0 } });
    const page = await api.page('/subscriptions', { status: '', page: 2, customerId: undefined, refundRequired: true });
    expect(fetchFn.mock.calls[0]![0]).toBe('/api/v1/subscriptions?page=2&refundRequired=true');
    expect(page.meta).toEqual({ page: 2, pageSize: 20, total: 0 });
  });

  it("turns the API's error shape into an ApiError with code, details and field errors", async () => {
    mockFetch(400, {
      error: { code: 'VALIDATION_ERROR', message: 'Request validation failed', details: [{ location: 'body', path: 'email', message: 'must be a valid email address' }], requestId: 'req-1' },
    });
    const err = await api.post('/auth/register', {}).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 400, code: 'VALIDATION_ERROR', requestId: 'req-1' });
    expect((err as ApiError).fieldErrors).toEqual({ email: 'must be a valid email address' });
  });

  it('keeps 409 conflict details (current version) for the screen', async () => {
    mockFetch(409, { error: { code: 'CONFLICT', message: 'Job was changed', details: { currentStatus: 'CANCELLED', currentVersion: 4 } } });
    const err = (await api.post('/installation-jobs/j/assign', {}).catch((e: unknown) => e)) as ApiError;
    expect(err.status).toBe(409);
    expect(err.details).toEqual({ currentStatus: 'CANCELLED', currentVersion: 4 });
    expect(err.fieldErrors).toEqual({});
  });

  it('a network failure becomes ApiError status 0 (isNetworkError)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    const err = (await api.get('/auth/me').catch((e: unknown) => e)) as ApiError;
    expect(err.isNetworkError).toBe(true);
    expect(err.code).toBe('NETWORK_ERROR');
  });

  it('calls the unauthorized handler on 401 only when a token was sent', async () => {
    const handler = vi.fn();
    setUnauthorizedHandler(handler);
    mockFetch(401, { error: { code: 'UNAUTHORIZED', message: 'Invalid email or password' } });

    await api.post('/auth/login', {}).catch(() => undefined); // no token: a failed login is not a logout
    expect(handler).not.toHaveBeenCalled();

    setAccessToken('expired');
    await api.get('/auth/me').catch(() => undefined);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('handles a non-JSON error body', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>Bad gateway</html>', { status: 502 })));
    const err = (await api.get('/health').catch((e: unknown) => e)) as ApiError;
    expect(err).toMatchObject({ status: 502, code: 'HTTP_ERROR', message: 'Request failed (502)' });
  });
});
