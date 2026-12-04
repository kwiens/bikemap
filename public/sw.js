// The site's service worker: it lets the map open, and draw our own trails
// and routes, with no signal. The same worker serves the website (and the
// installed PWA) and the Expo app's WebView; see docs/guides/offline.md.
//
// What it never does:
// - Touch another origin. Mapbox's terms forbid caching its tiles, styles
//   and fonts outside its SDKs, so every cross-origin request (Mapbox, the
//   OpenStreetMap US tiles, bike share feeds) goes straight to the network.
//   Offline, the basemap is whatever the browser's own HTTP cache still
//   holds, which is usually nothing, and the map draws on a blank background.
// - Pin an old build. Pages are network-first: online, every launch gets the
//   deployed HTML, and the HTML names its own content-hashed chunks.
// - Touch the admin, Payload's API, Next's client-side navigation requests
//   (`_rsc`), which carry per-user or per-router state, or `/.well-known/`
//   (app-link verification files).
//
// Tested by tests/service-worker.test.ts, which runs this file as is.

// Bumping this drops every cache the worker has made (on activate).
const CACHE_VERSION = 'v1';
const CACHE_PREFIX = 'bikemap-';
const PAGE_CACHE = `${CACHE_PREFIX}pages-${CACHE_VERSION}`;
const ASSET_CACHE = `${CACHE_PREFIX}assets-${CACHE_VERSION}`;
const DATA_CACHE = `${CACHE_PREFIX}data-${CACHE_VERSION}`;
const PROFILE_CACHE = `${CACHE_PREFIX}profiles-${CACHE_VERSION}`;

/** Stamped on every stored response: when it was fetched, in epoch ms. */
const SAVED_AT_HEADER = 'X-Bikemap-Saved-At';

/** The pages that open offline. Everything else navigates normally. */
const OFFLINE_PAGES = ['/', '/about'];

/**
 * How long a page or data request may take before the saved copy answers
 * instead. The request carries on and refreshes the cache for next time.
 * Pages get long enough for a cold server render after a deploy, so a
 * deploy reaches every rider whose launch can load a page at all; data gets
 * less than the page's own route-fetch timeout (5 s).
 */
const PAGE_TIMEOUT_MS = 10_000;
const DATA_TIMEOUT_MS = 4_000;

/**
 * Saved pages and data older than this are not served: past a month,
 * closures and reroutes make no map the more honest answer.
 */
const MAX_SAVED_AGE_MS = 30 * 24 * 60 * 60 * 1000;

/** Entries per cache; the least recently refreshed go first. */
const CACHE_LIMITS = {
  [PAGE_CACHE]: 10,
  [ASSET_CACHE]: 400,
  [DATA_CACHE]: 40,
  // Every trail in a city, from both the database and the static files.
  [PROFILE_CACHE]: 600,
};

/**
 * A cache-first entry served from the cache is saved again (moving it to the
 * end of the eviction order) once it is older than this. Without it, the
 * build files every launch uses, saved on the first, would be the first to
 * go when the cache fills; with it, each is rewritten at most once a minute.
 */
const REFRESH_ORDER_AFTER_MS = 60 * 1000;

/** The most URLs one `bikemap:save-urls` message may ask for. */
const MAX_SAVE_URLS = 300;

/**
 * Background saving of every trail's elevation profile
 * (`bikemap:save-profiles`): at most this many trails per message, this
 * many requests at a time, and a profile saved more recently than this is
 * not fetched again.
 */
const MAX_SAVE_PROFILES = 600;
const PROFILE_SAVE_CONCURRENCY = 4;
const PROFILE_REFRESH_MS = 7 * 24 * 60 * 60 * 1000;

const NETWORK_FIRST = 'network-first';
const CACHE_FIRST = 'cache-first';
const STALE_WHILE_REVALIDATE = 'stale-while-revalidate';

self.addEventListener('install', () => {
  // A new worker only adds caching rules; it never changes what a running
  // page already loaded, so there is nothing to wait for.
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const current = new Set(Object.keys(CACHE_LIMITS));
      for (const name of await caches.keys()) {
        if (name.startsWith(CACHE_PREFIX) && !current.has(name)) {
          await caches.delete(name);
        }
      }
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  const rule = ruleFor(event.request);
  if (!rule) return;
  event.respondWith(respond(event, rule));
});

// The page that registered the worker loaded before the worker could see
// it. It sends what it loaded (register-sw.js) so the very first launch is
// enough to open offline next time.
self.addEventListener('message', (event) => {
  const message = event.data;
  if (message?.type === 'bikemap:save-urls' && Array.isArray(message.urls)) {
    event.waitUntil(
      saveUrls(message.page, message.urls.slice(0, MAX_SAVE_URLS)),
    );
  }
  // Every trail's elevation chart, so a chart the rider never opened online
  // still draws offline (src/utils/offline-copies.ts).
  if (
    message?.type === 'bikemap:save-profiles' &&
    Array.isArray(message.profiles)
  ) {
    event.waitUntil(
      saveProfiles(message.profiles.slice(0, MAX_SAVE_PROFILES)),
    );
  }
});

/**
 * Which rule answers a request, or null to leave it to the network.
 * Takes a plain `{ url, method, mode, headers }` so tests need no `Request`.
 */
function ruleFor(request) {
  if (request.method !== 'GET') return null;
  let url;
  try {
    url = new URL(request.url);
  } catch {
    return null;
  }
  if (url.origin !== self.location.origin) return null;
  const path = url.pathname;

  if (request.mode === 'navigate') {
    return OFFLINE_PAGES.includes(path)
      ? {
          cache: PAGE_CACHE,
          strategy: NETWORK_FIRST,
          timeoutMs: PAGE_TIMEOUT_MS,
          key: pageKey(url),
        }
      : null;
  }
  // Next's client-side navigations and prefetches. Offline they fail, and
  // Next falls back to a full navigation, which the page rule answers.
  if (url.searchParams.has('_rsc') || request.headers?.get('RSC') === '1') {
    return null;
  }
  // Content-hashed: a deploy changes the name, never the bytes.
  if (path.startsWith('/_next/static/')) {
    return { cache: ASSET_CACHE, strategy: CACHE_FIRST, key: url.href };
  }
  if (path.startsWith('/api/map/elevation/') || path.startsWith('/data/elevation/')) {
    return {
      cache: PROFILE_CACHE,
      strategy: NETWORK_FIRST,
      timeoutMs: DATA_TIMEOUT_MS,
      key: url.href,
    };
  }
  if (
    path === '/api/map/trails' ||
    path === '/api/map/routes' ||
    path.startsWith('/data/')
  ) {
    return {
      cache: DATA_CACHE,
      strategy: NETWORK_FIRST,
      timeoutMs: DATA_TIMEOUT_MS,
      key: url.href,
    };
  }
  if (
    path.startsWith('/api/') ||
    path.startsWith('/admin') ||
    path.startsWith('/_next/') ||
    // App-link verification files: the OS fetches them itself, and a stale
    // copy served to the page would only hide what the site really serves.
    path.startsWith('/.well-known/')
  ) {
    return null;
  }
  // Other files in public/ (icons, the manifest, fonts, images). Not the
  // worker itself: the browser fetches that outside the worker anyway.
  if (/\.[a-z0-9]+$/i.test(path) && path !== '/sw.js') {
    return { cache: ASSET_CACHE, strategy: STALE_WHILE_REVALIDATE, key: url.href };
  }
  return null;
}

/**
 * A page's cache key: its path, plus `city` (which picks what the server
 * renders). Every other query parameter (`?trail=`, `?route=`) is read by
 * the page in the browser, so a deep link opens offline from the one copy.
 */
function pageKey(url) {
  const key = new URL(url.pathname, url.origin);
  const city = url.searchParams.get('city');
  if (city) key.searchParams.set('city', city);
  return key.href;
}

async function respond(event, rule) {
  if (rule.strategy === CACHE_FIRST) {
    const saved = await savedCopy(rule, Infinity);
    if (!saved) return fetchAndSave(event, rule);
    const savedAt = Number(saved.headers.get(SAVED_AT_HEADER));
    if (!(Date.now() - savedAt <= REFRESH_ORDER_AFTER_MS)) {
      event.waitUntil(save(rule, saved.clone()).catch(noop));
    }
    return saved;
  }
  if (rule.strategy === STALE_WHILE_REVALIDATE) {
    const refresh = fetchAndSave(event, rule);
    event.waitUntil(refresh.then(noop, noop));
    const saved = await savedCopy(rule, Infinity);
    return saved ?? refresh;
  }
  return networkFirst(event, rule);
}

/**
 * The network's answer when it gives one in time; otherwise the saved copy;
 * otherwise whatever the network does in the end (a rejection, for a
 * navigation, is the offline error the app's own offline screen catches).
 */
async function networkFirst(event, rule) {
  const fromNetwork = fetchAndSave(event, rule);
  // Outlives the response: a late answer still refreshes the cache.
  event.waitUntil(fromNetwork.then(noop, noop));

  if (self.navigator.onLine !== false) {
    const first = await Promise.race([
      fromNetwork.then(
        (response) => ({ response }),
        () => ({ failed: true }),
      ),
      delay(rule.timeoutMs).then(() => ({ timedOut: true })),
    ]);
    // A server error falls through to the saved copy, if there is one.
    if (first.response && first.response.status < 500) return first.response;
  }
  const saved = await savedCopy(rule, MAX_SAVED_AGE_MS);
  return saved ?? fromNetwork;
}

/** Fetches a request and, when the answer is worth keeping, saves it. */
async function fetchAndSave(event, rule) {
  const response = await fetch(event.request);
  if (isSavable(response)) {
    event.waitUntil(save(rule, response.clone()).catch(noop));
  }
  return response;
}

function isSavable(response) {
  // Not a redirect (a navigation's is opaque) and not an error page.
  return (
    response.status === 200 &&
    !response.redirected &&
    (response.type === 'basic' || response.type === 'default')
  );
}

async function save(rule, response) {
  const headers = new Headers(response.headers);
  headers.set(SAVED_AT_HEADER, String(Date.now()));
  // The body is stored decoded; `Vary` would stop a plain-URL lookup from
  // ever matching what Next's navigation headers stored.
  headers.delete('content-encoding');
  headers.delete('content-length');
  headers.delete('vary');
  const body = await response.arrayBuffer();
  const cache = await caches.open(rule.cache);
  await cache.put(
    rule.key,
    new Response(body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    }),
  );
  await trim(cache, CACHE_LIMITS[rule.cache]);
}

/** The saved copy for a rule, unless it is older than `maxAgeMs`. */
async function savedCopy(rule, maxAgeMs) {
  const cache = await caches.open(rule.cache);
  const response = await cache.match(rule.key, { ignoreVary: true });
  if (!response) return null;
  const savedAt = Number(response.headers.get(SAVED_AT_HEADER));
  if (!(Date.now() - savedAt <= maxAgeMs)) {
    await cache.delete(rule.key);
    return null;
  }
  return response;
}

/** Drops the entries saved longest ago until the cache fits its limit. */
async function trim(cache, limit) {
  const keys = await cache.keys();
  // `put` replaces an entry at the end, so key order is refresh order.
  for (const key of keys.slice(0, Math.max(0, keys.length - limit))) {
    await cache.delete(key);
  }
}

async function saveUrls(page, urls) {
  // With the registering page comes home, where the app starts, whichever
  // page registered the worker. Later messages carry only late files.
  const pages =
    typeof page === 'string'
      ? [new URL('/', self.location.origin).href, page]
      : [];
  const requests = [
    ...pages.map((url) => ({ url, mode: 'navigate' })),
    ...urls
      .filter((url) => typeof url === 'string')
      .map((url) => ({
        url: new URL(url, self.location.origin).href,
        mode: 'no-cors',
      })),
  ];
  const seen = new Set();
  await Promise.all(
    requests.map(async ({ url, mode }) => {
      const request = { url, method: 'GET', mode, headers: new Headers() };
      const rule = ruleFor(request);
      if (!rule || seen.has(`${rule.cache} ${rule.key}`)) return;
      seen.add(`${rule.cache} ${rule.key}`);
      if (rule.strategy === CACHE_FIRST && (await savedCopy(rule, Infinity))) {
        return;
      }
      try {
        // A plain GET: a navigation request cannot be constructed here, and
        // the server answers the same HTML to one.
        const response = await fetch(url, { credentials: 'same-origin' });
        if (isSavable(response)) await save(rule, response);
      } catch {
        // Offline already, or the server is down; the next launch retries.
      }
    }),
  );
}

/**
 * Saves each `{ database, file }` profile pair the way the chart loads it:
 * the database's profile, or the checked-in file when the database has none.
 * Stops at the first network failure: the device has gone offline.
 */
async function saveProfiles(pairs) {
  const queue = pairs.filter(
    (pair) =>
      typeof pair?.database === 'string' && typeof pair?.file === 'string',
  );
  let isOffline = false;
  const worker = async () => {
    while (queue.length > 0 && !isOffline) {
      const pair = queue.shift();
      try {
        await saveProfile(pair);
      } catch {
        isOffline = true;
      }
    }
  };
  await Promise.all(
    Array.from({ length: PROFILE_SAVE_CONCURRENCY }, worker),
  );
}

async function saveProfile({ database, file }) {
  for (const path of [database, file]) {
    // The page sends paths; a rule needs an absolute URL.
    const url = new URL(path, self.location.origin).href;
    const rule = ruleFor({ url, method: 'GET', mode: 'cors', headers: new Headers() });
    // Only profile URLs: the message cannot fill any other cache.
    if (rule?.cache !== PROFILE_CACHE) return;
    if (await isSavedSince(rule, Date.now() - PROFILE_REFRESH_MS)) return;
    const response = await fetch(url, { credentials: 'same-origin' });
    if (isSavable(response)) {
      await save(rule, response);
      return;
    }
    // A 404 from the database means "no stored profile": try the file.
  }
}

/** Whether the rule's saved copy was saved at or after `sinceMs`. */
async function isSavedSince(rule, sinceMs) {
  const cache = await caches.open(rule.cache);
  const response = await cache.match(rule.key, { ignoreVary: true });
  return Number(response?.headers.get(SAVED_AT_HEADER)) >= sinceMs;
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function noop() {}
