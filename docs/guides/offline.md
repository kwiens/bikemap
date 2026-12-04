# Offline: opening the map with no signal

Riders lose signal on trails. After one online launch, the site (in a
browser, as an installed PWA, and inside the Expo app) opens with no
connection. It draws the city's own trails and routes, shows elevation charts
for trails viewed before, and records rides. The Mapbox basemap does not
work offline.

## What works offline

| | Offline | Where it comes from |
|---|---|---|
| The map page (`/`, `/about`) | Opens | Service worker, saved on the last online launch |
| Curated trails and routes | Draw | Service worker: `/api/map/trails`, `/api/map/routes`, `/data/**` |
| Sidebar lists and trail stats | Shown | Rendered into the saved page |
| Elevation chart | For trails viewed online before | Service worker: `/api/map/elevation/**`, `/data/elevation/**` |
| GPS, compass, ride recording, ride history | Work | The device, the app's ride files and IndexedDB; nothing to fetch |
| Ride elevation correction | Only for terrain tiles fetched before | `/terrain/**`, saved like any public file; a miss keeps the GPS altitude |
| Basemap | Usually blank | Never cached by us (below) |
| Nationwide OSM trails, bike share, search | No | Other origins; never cached |

The rider sees a banner ("You're offline. Trails and routes saved 3 days
ago.") while the browser reports no network (`OfflineBanner`). The age is
`CityContent.readAtMs`, the time the server read the content the page shows.
In a page the worker saved, that is the time of the last online launch.

## Why the basemap is blank

Mapbox's terms forbid caching its tiles, styles and fonts outside its SDKs,
and its offline system only covers Mapbox-hosted tilesets. So the worker
never touches another origin. With no connection the style request fails and
`loadOptimizedMapStyle` returns `offlineMapStyle()`: a grey background with
no sources, on which the city's own layers draw as usual.
`waitForMapLoad` also swaps in that style if a style from the browser's HTTP
cache loads but its imports do not, and it no longer gives up on the map
because tiles fail. If the browser still has a fresh copy of the style and
some tiles in its own HTTP cache, or Mapbox GL JS has tiles in its own cache,
those draw. That is the browser and the SDK honouring Mapbox's own cache
headers, not us.

An offline basemap belongs with the move to MapLibre and self-hosted tiles
(`native/README.md`, "Native map: the plan"). The plan for it is
[docs/plans/offline-basemap.md](../plans/offline-basemap.md).

## The service worker (`public/sw.js`)

Plain JavaScript served as is, registered by `public/register-sw.js` on every
host except local development hosts. Its rules, all tested in
`tests/service-worker.test.ts`:

- **Pages** (`/`, `/about`; navigations only): network first. Online, every
  launch gets the deployed HTML. The saved copy answers when the network
  fails, returns a 5xx, or takes more than 10 s (long enough for a cold
  render after a deploy). The late answer still replaces the saved copy for
  next time. With `navigator.onLine === false` the saved copy answers at
  once. The key is the path plus `?city=`. Other query parameters
  (`?trail=`, `?route=`) are read in the browser, so a deep link opens from
  the same copy.
- **Map data** (`/api/map/trails`, `/api/map/routes`, `/data/**`) and
  **elevation profiles** (`/api/map/elevation/**`, `/data/elevation/**`):
  network first, with a 4 s timeout. This is the freshness policy. Online, a
  content edit arrives exactly as fast as it would without the worker (the
  endpoints' own `Cache-Control` still applies through the HTTP cache). The
  saved copy is only for when the network fails.
- **Build files** (`/_next/static/**`): cache first. They are content-hashed,
  so a deploy changes names, never bytes.
- **Other public files** (icons, fonts, the manifest): stale while
  revalidate.
- **Never**: other origins, `/admin`, other `/api/` routes, Next's `_rsc`
  requests, `/.well-known/` (app-link verification), non-GET requests,
  `/sw.js`, pages other than the two above.
- **Age limit**: a saved page or data older than 30 days is deleted instead
  of served. Past that, an offline launch gets the app's offline screen.
- **Size limits**: 10 pages, 40 data files, 300 profiles, 400 build and
  public files. The entries refreshed longest ago go first.
- Every saved response carries `X-Bikemap-Saved-At` (epoch ms).

**The first launch.** The page that registers the worker loaded before the
worker existed, so none of its requests went through it. Once the worker
takes control (`clients.claim()`), `register-sw.js` posts
`bikemap:save-urls` with the page URL and every same-origin resource in
`performance.getEntriesByType('resource')`. The worker fetches and saves the
ones its rules cover, plus `/`. One online launch is therefore enough.

**Never pinning an old build.**

- Pages are network first (above).
- `/sw.js` is served `Cache-Control: no-cache` (`next.config.ts`) and
  registered with `updateViaCache: 'none'`, so a new worker is picked up on
  the next launch.
- The worker calls `skipWaiting()`. That is safe because a new worker only
  changes which requests it saves, never a running page.
- Bumping `CACHE_VERSION` deletes every cache the worker made on activate.
- To retire the worker, ship a `sw.js` that unregisters itself. Do not delete
  the file: a failed update (404) leaves the installed worker in place.

## Inside the Expo app

- **Android**: the WebView runs service workers as Chrome does. Nothing to
  configure.
- **iOS**: WKWebView turns service workers off in any app without the
  browser entitlement unless the view sets `limitsNavigationsToAppBoundDomains`
  (`WKWebView.mm`). It registers one only for a registrable domain listed in
  the app's `WKAppBoundDomains` (`SWServer::validateRegistrationDomain`).
  `native/app.config.ts` lists the site's host when it is https. WebKit
  reduces entries to registrable domains, so `www.` and apex are both
  covered. `MapShell` then sets the limit. Two consequences, neither of which
  changes the app:
  - Main-frame navigation off the listed domains fails. `MapShell` already
    sends those links to the OS before WebKit sees them. Frames from other
    sites still load.
  - WebKit refuses injected scripts and `evaluateJavaScript` in frames that
    are not app-bound. The bridge only talks to the site's own main frame.
  - A dev build pointed at the LAN dev server (plain http) lists nothing and
    sets no limit. It has no service worker, which needs a secure origin
    anyway.
- **First launch with no signal**: the worker has no saved page and rejects
  the navigation. `isOfflineError` (`native/src/network-errors.ts`) reads
  that as offline: iOS reports domain `WebKitServiceWorker`, Android
  `ERROR_UNKNOWN` (-1). `MapShell`'s offline screen shows, as before.
- **Why not serve cached files from the native side**: react-native-webview
  exposes no request interception (no `shouldInterceptRequest` on Android,
  no `WKURLSchemeHandler` on iOS), and WKWebView cannot intercept http(s) at
  all. Native serving would mean a custom scheme or a local HTTP server. That
  would move the site to another origin and lose its IndexedDB ride history,
  cookies and the bridge's origin checks.

## Checking it

- Unit: `pnpm test:run tests/service-worker.test.ts`, plus `OfflineBanner`,
  `format`, the `offline basemap` cases in `src/utils/map.test.ts`, and
  `native/src/network-errors.test.ts`.
- Browser: `pnpm build && pnpm start`, then open the site by a host
  `register-sw.js` does not skip (a production or preview URL), load the
  map, go offline in DevTools (Network → Offline), and reload.
- Device: `native/README.md`, "Checking offline".
