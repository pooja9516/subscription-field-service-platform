import { describe, expect, it, vi } from 'vitest';
import source from '../../public/sw.js?raw';

/**
 * Runs public/sw.js inside a tiny fake service-worker environment
 * (event registry, Cache Storage and fetch), so its caching rules are tested
 * without a browser.
 */
const ORIGIN = 'https://app.example';

const INDEX_HTML = `<!doctype html><html><head>
<script type="module" crossorigin src="/assets/index-abc123.js"></script>
<link rel="stylesheet" crossorigin href="/assets/index-def456.css">
</head><body><div id="root"></div></body></html>`;

function loadWorker(network: (url: string) => Promise<Response>) {
  const handlers: Record<string, (event: any) => void> = {};
  const store = new Map<string, Response>();
  const keyOf = (req: string | Request) => new URL(typeof req === 'string' ? req : req.url, ORIGIN).pathname;
  const cache = {
    put: async (req: string | Request, res: Response) => void store.set(keyOf(req), res),
    addAll: async (urls: string[]) => {
      for (const u of urls) store.set(keyOf(u), await network(u));
    },
  };
  const caches = {
    open: async () => cache,
    keys: async () => ['app-shell-v1', 'app-shell-v0'],
    delete: vi.fn(async () => true),
    match: async (req: string | Request) => store.get(keyOf(req))?.clone(),
  };
  const self = {
    location: { origin: ORIGIN },
    addEventListener: (type: string, fn: (event: any) => void) => (handlers[type] = fn),
    skipWaiting: vi.fn(async () => undefined),
    clients: { claim: vi.fn(async () => undefined) },
  };
  const fetchFn = vi.fn((input: string | Request) => network(typeof input === 'string' ? input : input.url));
  new Function('self', 'caches', 'fetch', source)(self, caches, fetchFn);

  async function lifecycle(type: 'install' | 'activate') {
    let work: Promise<unknown> = Promise.resolve();
    handlers[type]!({ waitUntil: (p: Promise<unknown>) => (work = p) });
    await work;
  }
  /** Dispatches a fetch event; returns the response, or null if the worker let the browser handle it. */
  async function request(path: string, mode: 'navigate' | 'cors' = 'cors', method = 'GET'): Promise<Response | null> {
    let responded: Promise<Response> | null = null;
    handlers.fetch!({ request: { url: `${ORIGIN}${path}`, mode, method }, respondWith: (p: Promise<Response>) => (responded = p) });
    return responded ? await responded : null;
  }
  return { lifecycle, request, store, caches, fetchFn };
}

const ok = (body: string) => new Response(body, { status: 200 });

describe('service worker (app shell for offline use)', () => {
  it('on install caches index.html and the hashed JS/CSS it references; old caches are removed on activate', async () => {
    const sw = loadWorker(async (url) => ok(url.endsWith('/index.html') ? INDEX_HTML : `asset ${url}`));
    await sw.lifecycle('install');
    expect([...sw.store.keys()].sort()).toEqual(['/assets/index-abc123.js', '/assets/index-def456.css', '/index.html']);

    await sw.lifecycle('activate');
    expect(sw.caches.delete).toHaveBeenCalledWith('app-shell-v0');
    expect(sw.caches.delete).not.toHaveBeenCalledWith('app-shell-v1');
  });

  it('offline: opening any app page (e.g. /engineer) returns the cached index.html', async () => {
    let online = true;
    const sw = loadWorker(async (url) => {
      if (!online) throw new TypeError('Failed to fetch');
      return ok(url.endsWith('/index.html') ? INDEX_HTML : 'asset');
    });
    await sw.lifecycle('install');
    online = false;

    const page = await sw.request('/engineer', 'navigate');
    expect(await page!.text()).toContain('<div id="root">');
    const js = await sw.request('/assets/index-abc123.js');
    expect(await js!.text()).toBe('asset');
  });

  it('online: page loads come from the network (a new deployment is picked up)', async () => {
    const sw = loadWorker(async (url) => ok(url.includes('/engineer') ? 'fresh page' : INDEX_HTML));
    await sw.lifecycle('install');
    const page = await sw.request('/engineer', 'navigate');
    expect(await page!.text()).toBe('fresh page');
  });

  it('never intercepts API calls or non-GET requests (data must always be fresh; the outbox is in IndexedDB)', async () => {
    const sw = loadWorker(async () => ok(INDEX_HTML));
    await sw.lifecycle('install');
    sw.fetchFn.mockClear();
    expect(await sw.request('/api/v1/sync/installation-updates', 'cors', 'POST')).toBeNull();
    expect(await sw.request('/api/v1/installation-jobs')).toBeNull();
    expect(await sw.request('/assets/x.js', 'cors', 'POST')).toBeNull();
    // Opening Swagger UI is a page navigation under /api: it must not be cached
    // (it would otherwise be stored as the app's index.html).
    expect(await sw.request('/api/docs', 'navigate')).toBeNull();
    expect(sw.fetchFn).not.toHaveBeenCalled();
    expect(await (await sw.caches.match('/index.html'))!.text()).toBe(INDEX_HTML);
  });
});
