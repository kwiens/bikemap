// The offline service worker's caching rules and freshness policy, tested
// by running public/sw.js itself (it is plain JavaScript served as is)
// against an in-memory Cache Storage and a mocked network.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import vm from 'node:vm';
import { afterEach, describe, expect, it, vi } from 'vitest';

const SOURCE = readFileSync(
  resolve(import.meta.dirname, '../public/sw.js'),
  'utf8',
);
const ORIGIN = 'https://www.bikechatt.com';
const PAGE_CACHE = 'bikemap-pages-v1';
const ASSET_CACHE = 'bikemap-assets-v1';
const DATA_CACHE = 'bikemap-data-v1';
const PROFILE_CACHE = 'bikemap-profiles-v1';
const SAVED_AT = 'X-Bikemap-Saved-At';
const DAY_MS = 24 * 60 * 60 * 1000;

afterEach(() => {
  vi.useRealTimers();
});

describe('service worker: pages', () => {
  it('answers from the network online and saves the page', async () => {
    const worker = startWorker();
    worker.network.mockResolvedValue(html('build 1'));

    const result = worker.fetch('/', { mode: 'navigate' });

    expect(await (await result.response)?.text()).toBe('build 1');
    await result.settled();
    const saved = await worker.saved(PAGE_CACHE, `${ORIGIN}/`);
    expect(await saved?.text()).toBe('build 1');
    expect(Number(saved?.headers.get(SAVED_AT))).toBeGreaterThan(0);
  });

  it('opens the saved page when the network fails', async () => {
    const worker = startWorker();
    await worker.save('/', 'build 1', { mode: 'navigate' });
    worker.network.mockRejectedValue(new TypeError('Load failed'));

    const response = await worker.fetch('/', { mode: 'navigate' }).response;

    expect(await response?.text()).toBe('build 1');
  });

  it('answers at once from the saved page when the device is offline', async () => {
    const worker = startWorker();
    await worker.save('/', 'build 1', { mode: 'navigate' });
    worker.navigator.onLine = false;
    // A request that never settles, as on a dead connection.
    worker.network.mockReturnValue(new Promise(() => {}));

    const response = await worker.fetch('/', { mode: 'navigate' }).response;

    expect(await response?.text()).toBe('build 1');
  });

  it('rejects a first launch with no network, for the app’s offline screen', async () => {
    const worker = startWorker();
    worker.network.mockRejectedValue(new TypeError('Load failed'));

    await expect(
      worker.fetch('/', { mode: 'navigate' }).response,
    ).rejects.toThrow('Load failed');
  });

  it('never pins an old build: online, the deployed page wins', async () => {
    const worker = startWorker();
    await worker.save('/', 'build 1', { mode: 'navigate' });
    worker.network.mockResolvedValue(html('build 2'));

    const result = worker.fetch('/', { mode: 'navigate' });

    expect(await (await result.response)?.text()).toBe('build 2');
    await result.settled();
    expect(await (await worker.saved(PAGE_CACHE, `${ORIGIN}/`))?.text()).toBe(
      'build 2',
    );
  });

  it('waits out a slow server before using the saved page, then refreshes it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] });
    const worker = startWorker();
    await worker.save('/', 'build 1', { mode: 'navigate' });
    let answer: (response: Response) => void = () => {};
    worker.network.mockReturnValue(
      new Promise<Response>((resolve) => {
        answer = resolve;
      }),
    );

    const result = worker.fetch('/', { mode: 'navigate' });
    const onAnswer = vi.fn();
    void result.response?.then(onAnswer);
    await vi.advanceTimersByTimeAsync(9_000);
    expect(onAnswer).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await onAnswer.mock.calls[0][0].text()).toBe('build 1');

    // The deploy arrives late; the next launch gets it.
    answer(html('build 2'));
    await result.settled();
    expect(await (await worker.saved(PAGE_CACHE, `${ORIGIN}/`))?.text()).toBe(
      'build 2',
    );
  });

  it('uses the saved page when the server errors, and does not save the error', async () => {
    const worker = startWorker();
    await worker.save('/', 'build 1', { mode: 'navigate' });
    worker.network.mockResolvedValue(html('down', 503));

    const result = worker.fetch('/', { mode: 'navigate' });

    expect(await (await result.response)?.text()).toBe('build 1');
    await result.settled();
    expect(await (await worker.saved(PAGE_CACHE, `${ORIGIN}/`))?.text()).toBe(
      'build 1',
    );
  });

  it('opens a deep link offline from the page’s one saved copy', async () => {
    const worker = startWorker();
    await worker.save('/', 'home', { mode: 'navigate' });
    worker.network.mockRejectedValue(new TypeError('offline'));

    const response = await worker.fetch('/?trail=Bauxite', {
      mode: 'navigate',
    }).response;

    expect(await response?.text()).toBe('home');
  });

  it('keeps a page rendered for another city apart', async () => {
    const worker = startWorker();
    await worker.save('/', 'chattanooga', { mode: 'navigate' });
    worker.network.mockRejectedValue(new TypeError('offline'));

    await expect(
      worker.fetch('/?city=bend', { mode: 'navigate' }).response,
    ).rejects.toThrow('offline');
  });

  it('does not serve a page saved more than 30 days ago', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const worker = startWorker();
    await worker.save('/', 'old', { mode: 'navigate' });
    vi.setSystemTime(Date.now() + 31 * DAY_MS);
    worker.network.mockRejectedValue(new TypeError('offline'));

    await expect(
      worker.fetch('/', { mode: 'navigate' }).response,
    ).rejects.toThrow('offline');
    expect(await worker.saved(PAGE_CACHE, `${ORIGIN}/`)).toBeUndefined();
  });

  it('does not save a redirect', async () => {
    const worker = startWorker();
    worker.network.mockResolvedValue(
      new Response(null, { status: 308, headers: { Location: '/' } }),
    );

    const result = worker.fetch('/', { mode: 'navigate' });
    await result.response;
    await result.settled();

    expect(await worker.saved(PAGE_CACHE, `${ORIGIN}/`)).toBeUndefined();
  });
});

describe('service worker: what it leaves alone', () => {
  it.each([
    ['another origin (Mapbox)', 'https://api.mapbox.com/styles/v1/x', {}],
    [
      'OpenStreetMap US tiles',
      'https://tiles.openstreetmap.us/vector/trails.json',
      {},
    ],
    ['the admin', '/admin', { mode: 'navigate' }],
    ['an unlisted page', '/export', { mode: 'navigate' }],
    ['an embed', '/embed?route=x', { mode: 'navigate' }],
    ['Payload’s API', '/api/trails?limit=10', {}],
    ['Next client navigation', '/about?_rsc=abc', {}],
    ['Next prefetch header', '/about', { headers: { RSC: '1' } }],
    ['a POST', '/api/map/trails?city=chattanooga', { method: 'POST' }],
    ['the worker itself', '/sw.js', {}],
    ['Android app-link verification', '/.well-known/assetlinks.json', {}],
    [
      'Apple app-link verification',
      '/.well-known/apple-app-site-association',
      {},
    ],
  ])('%s', (_name, url, options) => {
    const worker = startWorker();

    expect(worker.fetch(url, options).response).toBeUndefined();
    expect(worker.network).not.toHaveBeenCalled();
  });
});

describe('service worker: build files', () => {
  it('serves hashed chunks from the cache once saved', async () => {
    const worker = startWorker();
    worker.network.mockResolvedValue(new Response('chunk'));
    const first = worker.fetch('/_next/static/chunks/abc123.js');
    await first.response;
    await first.settled();

    const response = await worker.fetch('/_next/static/chunks/abc123.js')
      .response;

    expect(await response?.text()).toBe('chunk');
    expect(worker.network).toHaveBeenCalledOnce();
  });

  it('keeps the chunks a launch uses when new ones fill the cache', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const worker = startWorker();
    await worker.save('/_next/static/chunks/map.js', 'map');
    for (let i = 0; i < 398; i++) {
      await worker.save(`/_next/static/chunks/old-${i}.js`, `${i}`);
    }
    // The next launch serves the map's chunk from the cache.
    vi.advanceTimersByTime(2 * 60 * 1000);
    const fetchesBefore = worker.network.mock.calls.length;
    const hit = worker.fetch('/_next/static/chunks/map.js');
    expect(await (await hit.response)?.text()).toBe('map');
    await hit.settled();
    expect(worker.network.mock.calls.length).toBe(fetchesBefore);
    // Then new chunks push the cache past its limit.
    await worker.save('/_next/static/chunks/new-1.js', 'new 1');
    await worker.save('/_next/static/chunks/new-2.js', 'new 2');

    const keys = await worker.keys(ASSET_CACHE);
    expect(keys).toHaveLength(400);
    expect(keys).toContain(`${ORIGIN}/_next/static/chunks/map.js`);
    expect(keys).not.toContain(`${ORIGIN}/_next/static/chunks/old-0.js`);
  });

  it('answers other public files from the cache and refreshes them', async () => {
    const worker = startWorker();
    await worker.save('/icons/icon-192.png', 'old icon');
    worker.network.mockResolvedValue(new Response('new icon'));

    const result = worker.fetch('/icons/icon-192.png');

    expect(await (await result.response)?.text()).toBe('old icon');
    await result.settled();
    expect(
      await (
        await worker.saved(ASSET_CACHE, `${ORIGIN}/icons/icon-192.png`)
      )?.text(),
    ).toBe('new icon');
  });
});

describe('service worker: trail and route data', () => {
  const TRAILS = '/api/map/trails?city=chattanooga';

  it('lets a content edit through as soon as the network answers', async () => {
    const worker = startWorker();
    await worker.save(TRAILS, 'before the edit');
    worker.network.mockResolvedValue(new Response('after the edit'));

    const result = worker.fetch(TRAILS);

    expect(await (await result.response)?.text()).toBe('after the edit');
    await result.settled();
    expect(
      await (await worker.saved(DATA_CACHE, ORIGIN + TRAILS))?.text(),
    ).toBe('after the edit');
  });

  it('draws the saved trails offline, stamped with when they were saved', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-01T12:00:00Z'));
    const worker = startWorker();
    await worker.save(TRAILS, '{"type":"FeatureCollection"}');
    vi.setSystemTime(new Date('2026-12-03T12:00:00Z'));
    worker.network.mockRejectedValue(new TypeError('offline'));

    const response = await worker.fetch(TRAILS).response;

    expect(await response?.text()).toBe('{"type":"FeatureCollection"}');
    expect(response?.headers.get(SAVED_AT)).toBe(
      String(Date.parse('2026-12-01T12:00:00Z')),
    );
  });

  it('gives a slow database 4 seconds before using the saved routes', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] });
    const worker = startWorker();
    await worker.save('/api/map/routes?city=chattanooga', 'saved routes');
    worker.network.mockReturnValue(new Promise(() => {}));

    const result = worker.fetch('/api/map/routes?city=chattanooga');
    await vi.advanceTimersByTimeAsync(4_000);

    expect(await (await result.response)?.text()).toBe('saved routes');
  });

  it('drops saved data older than 30 days instead of serving it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const worker = startWorker();
    await worker.save(TRAILS, 'stale');
    vi.setSystemTime(Date.now() + 31 * DAY_MS);
    worker.network.mockRejectedValue(new TypeError('offline'));

    await expect(worker.fetch(TRAILS).response).rejects.toThrow('offline');
    expect(await worker.saved(DATA_CACHE, ORIGIN + TRAILS)).toBeUndefined();
  });

  it('keeps the static fallback files too', async () => {
    const worker = startWorker();
    await worker.save('/data/chattanooga/trails.geojson', 'fallback');
    worker.network.mockRejectedValue(new TypeError('offline'));

    const response = await worker.fetch('/data/chattanooga/trails.geojson')
      .response;

    expect(await response?.text()).toBe('fallback');
  });

  it('keeps elevation profiles for trails viewed before, apart from map data', async () => {
    const worker = startWorker();
    await worker.save('/api/map/elevation/bauxite?city=chattanooga', 'profile');
    worker.network.mockRejectedValue(new TypeError('offline'));

    const viewed = await worker.fetch(
      '/api/map/elevation/bauxite?city=chattanooga',
    ).response;
    const unseen = worker.fetch(
      '/api/map/elevation/lookout?city=chattanooga',
    ).response;

    expect(await viewed?.text()).toBe('profile');
    await expect(unseen).rejects.toThrow('offline');
    expect(
      await worker.saved(
        PROFILE_CACHE,
        `${ORIGIN}/api/map/elevation/bauxite?city=chattanooga`,
      ),
    ).toBeDefined();
  });

  it('forgets the least recently refreshed profiles past its limit', async () => {
    const worker = startWorker();
    for (let i = 0; i <= 600; i++) {
      await worker.save(`/api/map/elevation/trail-${i}?city=bend`, `${i}`);
    }

    const keys = await worker.keys(PROFILE_CACHE);

    expect(keys).toHaveLength(600);
    expect(keys[0]).toBe(`${ORIGIN}/api/map/elevation/trail-1?city=bend`);
  });
});

describe('service worker: saving every elevation chart', () => {
  // Paths, as the page sends them (`elevationProfileUrls`).
  const BAUXITE = {
    database: '/api/map/elevation/bauxite?city=chattanooga',
    file: '/data/elevation/chattanooga/bauxite.json',
  };
  const LOOKOUT = {
    database: '/api/map/elevation/lookout?city=chattanooga',
    file: '/data/elevation/chattanooga/lookout.json',
  };

  function saveProfiles(
    worker: ReturnType<typeof startWorker>,
    profiles: unknown[],
  ) {
    return worker.dispatch('message', {
      data: { type: 'bikemap:save-profiles', profiles },
    });
  }

  it('saves the database profile, or the file when the database has none', async () => {
    const worker = startWorker();
    worker.network.mockImplementation(async (url: string) =>
      url.startsWith(`${ORIGIN}/api/map/elevation/lookout`)
        ? new Response('missing', { status: 404 })
        : new Response(`profile at ${url}`),
    );

    await saveProfiles(worker, [BAUXITE, LOOKOUT]);

    expect(await worker.keys(PROFILE_CACHE)).toEqual(
      expect.arrayContaining([
        ORIGIN + BAUXITE.database,
        ORIGIN + LOOKOUT.file,
      ]),
    );
    expect(await worker.keys(PROFILE_CACHE)).toHaveLength(2);
  });

  it('opens a chart offline that the rider never opened online', async () => {
    const worker = startWorker();
    worker.network.mockResolvedValue(new Response('profile'));
    await saveProfiles(worker, [BAUXITE]);
    worker.network.mockRejectedValue(new TypeError('offline'));

    const response = await worker.fetch(BAUXITE.database).response;

    expect(await response?.text()).toBe('profile');
  });

  it('does not fetch a profile saved within the week again', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const worker = startWorker();
    worker.network.mockResolvedValue(new Response('profile'));
    await saveProfiles(worker, [BAUXITE]);

    vi.setSystemTime(Date.now() + 6 * DAY_MS);
    await saveProfiles(worker, [BAUXITE]);
    expect(worker.network).toHaveBeenCalledOnce();

    vi.setSystemTime(Date.now() + 2 * DAY_MS);
    await saveProfiles(worker, [BAUXITE]);
    expect(worker.network).toHaveBeenCalledTimes(2);
  });

  it('fills only the profile cache, whatever the message names', async () => {
    const worker = startWorker();
    worker.network.mockResolvedValue(new Response('anything'));

    await saveProfiles(worker, [
      { database: `${ORIGIN}/api/users/me`, file: `${ORIGIN}/admin` },
      {
        database: 'https://api.mapbox.com/x',
        file: `${ORIGIN}/_next/static/chunks/a.js`,
      },
      'not a pair',
    ]);

    expect(worker.network).not.toHaveBeenCalled();
    expect(await worker.caches.keys()).toEqual([]);
  });

  it('stops at the first network failure', async () => {
    const worker = startWorker();
    worker.network.mockRejectedValue(new TypeError('offline'));
    const trails = Array.from({ length: 20 }, (_, i) => ({
      database: `/api/map/elevation/t${i}?city=bend`,
      file: `/data/elevation/bend/t${i}.json`,
    }));

    await saveProfiles(worker, trails);

    // One request per concurrent worker, then each gives up.
    expect(worker.network.mock.calls.length).toBeLessThanOrEqual(4);
  });
});

describe('service worker: lifecycle', () => {
  it('drops caches from older versions and takes over open pages', async () => {
    const worker = startWorker();
    await worker.caches.open('bikemap-pages-v0');
    await worker.caches.open('bikemap-v1');
    await worker.caches.open(PAGE_CACHE);
    await worker.caches.open('mapbox-tiles');

    await worker.dispatch('activate');

    expect(await worker.caches.keys()).toEqual([PAGE_CACHE, 'mapbox-tiles']);
    expect(worker.clients.claim).toHaveBeenCalled();
  });

  it('saves what the first page loaded before the worker could see it', async () => {
    const worker = startWorker();
    worker.network.mockImplementation(
      async (url: string) => new Response(`body of ${url}`),
    );

    await worker.dispatch('message', {
      data: {
        type: 'bikemap:save-urls',
        page: `${ORIGIN}/about`,
        urls: [
          `${ORIGIN}/_next/static/chunks/main.js`,
          `${ORIGIN}/api/map/trails?city=chattanooga`,
          `${ORIGIN}/api/users/me`,
          'https://api.mapbox.com/styles/v1/x',
          42,
        ],
      },
    });

    expect(await worker.keys(PAGE_CACHE)).toEqual([
      `${ORIGIN}/`,
      `${ORIGIN}/about`,
    ]);
    expect(await worker.keys(ASSET_CACHE)).toEqual([
      `${ORIGIN}/_next/static/chunks/main.js`,
    ]);
    expect(await worker.keys(DATA_CACHE)).toEqual([
      `${ORIGIN}/api/map/trails?city=chattanooga`,
    ]);
    expect(worker.network).toHaveBeenCalledTimes(4);
  });

  it('saves files that finished loading after the takeover, without the page', async () => {
    const worker = startWorker();
    worker.network.mockResolvedValue(new Response('mapbox-gl'));

    await worker.dispatch('message', {
      data: {
        type: 'bikemap:save-urls',
        urls: [`${ORIGIN}/_next/static/chunks/mapbox-gl.js`],
      },
    });

    expect(await worker.keys(ASSET_CACHE)).toEqual([
      `${ORIGIN}/_next/static/chunks/mapbox-gl.js`,
    ]);
    expect(await worker.keys(PAGE_CACHE)).toEqual([]);
    expect(worker.network).toHaveBeenCalledOnce();
  });
});

// --- Harness ---------------------------------------------------------------

interface FakeRequestOptions {
  mode?: string;
  method?: string;
  headers?: Record<string, string>;
}

function startWorker() {
  const listeners = new Map<string, (event: unknown) => void>();
  const network = vi.fn();
  const navigator = { onLine: true };
  const caches = new FakeCacheStorage();
  const clients = { claim: vi.fn(async () => {}) };
  const self = {
    location: new URL(`${ORIGIN}/sw.js`),
    navigator,
    clients,
    skipWaiting: vi.fn(),
    addEventListener: (type: string, listener: (event: unknown) => void) =>
      listeners.set(type, listener),
  };
  vm.runInContext(
    SOURCE,
    vm.createContext({
      self,
      caches,
      clients,
      fetch: (...args: unknown[]) => network(...args),
      Headers,
      Response,
      URL,
      Date,
      // Looked up per call, so fake timers installed later still apply.
      setTimeout: (callback: () => void, ms: number) =>
        setTimeout(callback, ms),
      console,
    }),
  );

  function fetch(path: string, options: FakeRequestOptions = {}) {
    const waits: Promise<unknown>[] = [];
    let response: Promise<Response> | undefined;
    const event = {
      request: {
        url: new URL(path, ORIGIN).href,
        method: options.method ?? 'GET',
        mode: options.mode ?? 'cors',
        headers: new Headers(options.headers),
      },
      respondWith(promise: Promise<Response>) {
        response = Promise.resolve(promise);
        waits.push(response.catch(() => {}));
      },
      waitUntil(promise: Promise<unknown>) {
        waits.push(Promise.resolve(promise).catch(() => {}));
      },
    };
    listeners.get('fetch')?.(event);
    return { response, settled: () => drain(waits) };
  }

  async function dispatch(type: string, init: object = {}) {
    const waits: Promise<unknown>[] = [];
    listeners.get(type)?.({
      ...init,
      waitUntil: (promise: Promise<unknown>) => waits.push(promise),
    });
    await drain(waits);
  }

  /** Saves `body` for `path` the way the worker does: through an online fetch. */
  async function save(
    path: string,
    body: string,
    options: FakeRequestOptions = {},
  ) {
    const previous = network.getMockImplementation();
    network.mockResolvedValueOnce(
      options.mode === 'navigate' ? html(body) : new Response(body),
    );
    const result = fetch(path, options);
    await result.response;
    await result.settled();
    if (previous) network.mockImplementation(previous);
  }

  async function saved(cacheName: string, key: string) {
    return (await caches.open(cacheName)).match(key);
  }

  async function keys(cacheName: string) {
    return (await caches.open(cacheName)).keys();
  }

  return {
    network,
    navigator,
    caches,
    clients,
    fetch,
    dispatch,
    save,
    saved,
    keys,
  };
}

/** Waits for every `waitUntil`, including ones added while waiting. */
async function drain(waits: Promise<unknown>[]) {
  let count = -1;
  while (count !== waits.length) {
    count = waits.length;
    await Promise.all(waits);
  }
}

function html(body: string, status = 200) {
  return new Response(body, {
    status,
    headers: { 'Content-Type': 'text/html', Vary: 'RSC, Accept-Encoding' },
  });
}

interface StoredResponse {
  body: ArrayBuffer;
  init: ResponseInit;
}

/** Cache Storage as the worker uses it: string keys, insertion order. */
class FakeCache {
  private entries = new Map<string, StoredResponse>();

  async match(key: string) {
    const stored = this.entries.get(String(key));
    return stored && new Response(stored.body.slice(0), stored.init);
  }

  async put(key: string, response: Response) {
    const body = await response.arrayBuffer();
    this.entries.delete(String(key));
    this.entries.set(String(key), {
      body,
      init: {
        status: response.status,
        statusText: response.statusText,
        headers: [...response.headers],
      },
    });
  }

  async delete(key: string) {
    return this.entries.delete(String(key));
  }

  async keys() {
    return [...this.entries.keys()];
  }
}

class FakeCacheStorage {
  private cachesByName = new Map<string, FakeCache>();

  async open(name: string) {
    let cache = this.cachesByName.get(name);
    if (!cache) {
      cache = new FakeCache();
      this.cachesByName.set(name, cache);
    }
    return cache;
  }

  async keys() {
    return [...this.cachesByName.keys()];
  }

  async delete(name: string) {
    return this.cachesByName.delete(name);
  }
}
