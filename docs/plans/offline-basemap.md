# Plan: a basemap that works offline

- **Status:** Proposed. Nothing here is built.
- **Date:** 2026-12-03
- **Builds on:** [de-mapbox.md](de-mapbox.md) (the case for MapLibre and
  open tiles), [offline.md](../guides/offline.md) (the service worker this
  extends), `native/README.md` "Native map: the plan" (Mapbox now, our own
  tiles later, so MapLibre).
- **Replaces, in de-mapbox.md:** the basemap choice (OpenFreeMap online,
  PMTiles only for self-hosters), the terrain choice (AWS Terrain Tiles)
  and the geocoder choice (Nominatim). Why:
  - OpenFreeMap is a hosted z/x/y service that can't be saved offline as
    one file.
  - AWS Terrain Tiles have been frozen since 2017 and stop at z15;
    Mapterhorn is current, open, and ships PMTiles extracts.
  - Nothing needs a geocoder (step 1).

  The rest of de-mapbox.md (library swap, overlay data, phases 0 and 5)
  still stands.

## The short version

- **Tiles:** one Protomaps vector extract per city (`.pmtiles`, z0–15), cut
  from the daily planet build. Hosted as an immutable file on our own object
  storage (Cloudflare R2), refreshed monthly by a CI job that opens a PR.
  **Chattanooga ≈ 25 MB, Bend ≈ 10–50 MB** depending on the region drawn
  (measured; table below).
- **Rendering:** MapLibre GL JS with the `pmtiles` protocol, a checked-in
  style generated from `@protomaps/basemaps`, and self-hosted glyphs and
  sprite.
- **Offline:** the page, not the service worker, stores the extract. A
  custom PMTiles `Source` keeps it in 1 MiB chunks in Cache Storage and
  reads tiles from there, falling back to the network. The worker learns
  one new rule: never touch `.pmtiles`.
- **Switch:** per city, behind `MapConfig.provider.kind`. The map library is
  loaded dynamically for that kind, so each city ships one library. Bend
  goes first. Chattanooga's routes whose geometry source is still
  `studio` (the route seed syncs five) must be imported before it can
  switch.

## Measured extract sizes

Method: a short script read the planet's PMTiles header and directories
over HTTP ranges (PMTiles v3 spec: Hilbert tile ids, delta-encoded
directories) and summed the deduplicated tile bytes in a bbox, zoom by zoom.
That total is what `pmtiles extract` copies: it keeps the planet's dedup
(go-pmtiles `pmtiles/extract.go:94-118`). To reproduce or measure another
region, `pmtiles extract <planet-url> out.pmtiles --bbox=… --maxzoom=15
--dry-run` reports the size without downloading tiles. Source: Protomaps build
`20261203.pmtiles` (140 GB, schema 4.15.2, max zoom 15). A sanity check read
the z14 tile over downtown Chattanooga and found "Market Street" in it.
Directory overhead is a few hundred KB on top.

**Vector basemap, Protomaps, cumulative MB from z0:**

| Region | bbox | ≤ z12 | ≤ z13 | ≤ z14 | **≤ z15** |
|---|---|---|---|---|---|
| Chattanooga (trails + padding) | -85.55,34.70,-84.80,35.30 | 2.7 | 5.8 | 12.2 | **24.9** |
| Bend core (town, Phil's, Bachelor) | -121.85,43.85,-121.15,44.20 | 1.7 | 2.8 | 5.1 | **9.4** |
| Bend, every curated trail's bbox | -122.75,43.35,-120.30,44.65 | 6.7 | 13.2 | 25.2 | **49.3** |

Z15 is the deepest the build has. MapLibre overzooms it, so streets and paths
stay sharp up to z18+. Each zoom roughly doubles the total, so z15 is worth
keeping on a trail map. Bend's full bbox is mostly empty forest between
clusters. Cutting with `--region` (a buffered hull of the city's trails and
routes, exported from Payload) instead of a bbox should land between the two
Bend rows.

**Terrain, Mapterhorn (Terrarium-encoded 512 px WebP), MB per zoom:**

| Region | ≤ z12 (≈16 m/px) | z13 alone | z14 alone |
|---|---|---|---|
| Chattanooga | 14.9 | 35.0 | 132.0 |
| Bend core | 8.8 | 17.2 | 18.4 (partial coverage) |
| Bend, every trail's bbox | 78.4 | 210.4 | 202.6 |

For comparison, `public/terrain/13` (256 px Terrain-RGB at z13, also ≈16
m/px) is 21 MB and covers Chattanooga only. A z0–12 Mapterhorn extract has
the same resolution at a similar size for Chattanooga and Bend core. Bend's
full trail bbox is 78 MB, so the region choice (open questions) matters
more for terrain than for the vector tiles.

## Tile source

**Protomaps over OpenMapTiles.** Protomaps publishes a daily planet as one
PMTiles file, so `pmtiles extract <planet-url> out.pmtiles --bbox=… --maxzoom=15`
cuts a city with ranged reads and nothing else (flags in go-pmtiles
`main.go:62-73`, release v1.31.2). The OpenMapTiles path (OpenFreeMap, as
de-mapbox.md suggested for the online default) ships planet MBTiles. A
per-city file would mean a full download and conversion, and OpenMapTiles
adds its own attribution requirement on top. The style question is the
same either way.

**Hosting.** Copy each extract to our own bucket. Protomaps keeps only the
past week of builds plus the latest build of each patch version, and its
docs say hotlinking the downloads is discouraged
(docs.protomaps.com/basemaps/downloads). build.protomaps.com also sends no
CORS header, so a browser could not read it anyway. Docs recommend
Cloudflare R2 (no egress fees). Note R2's latency warning (≥ 500 ms is
possible); the offline copy hides it after the first save. Requirements on
the bucket (docs.protomaps.com/pmtiles/cloud-storage):

- Range requests.
- CORS: `GET, HEAD`; allowed headers `range, if-match`; **expose `ETag`**.
  The `pmtiles` client never sends `If-Match` but reads ETag to detect a
  changed file (`js/src/index.ts:399-453`).
- An immutable name per build: `basemap/<city>/<YYYYMMDD>.pmtiles`. Never
  overwrite a file in place: a changed ETag mid-session makes the client
  throw `EtagMismatch` and reload.
- A host the CSP allows: add it to the city provider's
  `contentSecurity.connectSrc`. `embed-headers.ts` already unions every
  city's.
- **One bucket for every environment.** Preview and production read the
  same immutable files, so a preview can never change what production
  serves.

Same-origin hosting (`public/`) is possible but wrong here: 25–50 MB per
city in git, and on every deploy.

**Where each city's region comes from.** Nothing is hand-maintained. The
bboxes in the size tables were for measuring only. `scripts/basemap-extract.ts`
reads each city's published trails and routes
(`/api/map/trails?city=…`, `/api/map/routes?city=…` on production) and
buffers their lines by 2 km. It merges the result into one GeoJSON
MultiPolygon and passes it to `pmtiles extract --region`. A new trail in a
new valley widens the next extract by itself. A city with no published
trails yet falls back to a bbox around `MapConfig.defaultView.center`.

**Credentials.** The workflow writes with an R2 API token scoped to that
one bucket, held as GitHub Actions secrets `R2_ACCOUNT_ID`,
`R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY` (S3-compatible, so
`aws s3 cp` works). The app never writes, so it needs no secret at runtime.
Step 3 documents these in `docs/DEPLOYING.md` next to the Mapbox token.

**A fork without R2** has two choices:
- Stay on `kind: 'mapbox'` (the default, unchanged).
- Run the same script and upload the file to any static host that answers
  Range requests with CORS (S3, GCS, nginx, Caddy; see Protomaps'
  cloud-storage page), then set the city's basemap URL.

Nothing in the app is specific to R2.

**Updating.** A scheduled workflow (monthly) runs `pmtiles extract` for each
city into R2 and opens a PR bumping the build date in that city's provider
config. Review = a screenshot of each city. A basemap a month old is fine;
OSM changes on our trails come through our own layers, not the basemap.
Clients see the new URL on their next online launch and replace their
offline copy in the background (below).

**Licensing and attribution.**

- Tile data: OSM, ODbL. Show "© OpenStreetMap" linked to
  openstreetmap.org/copyright. Landcover, if a style shows it, is ESA
  WorldCover (CC-BY 4.0) and needs its credit too
  (basemaps `LICENSE_DATA.md`). We redistribute the extract unchanged, so it
  stays ODbL; nothing of ours is merged into it.
- Style: CC0. Code (`@protomaps/basemaps`, `pmtiles`): BSD-3. Sprite:
  derived from MIT tangrams icons. Fonts: Noto Sans, SIL OFL.
- Terrain (Mapterhorn): no license of its own. Credit the underlying
  sources by linking mapterhorn.com/attribution; US data is USGS 3DEP
  (public domain).
- Customary credit: "Protomaps". MapLibre's `AttributionControl` shows
  whatever the sources declare, so put these strings on the sources.
- Mapbox Product Terms §1.13 bars combining Mapbox content with
  share-alike data in a way that would put the Mapbox content under that
  licence. Switching whole cities, never mixing providers in one map,
  stays clear of it.

## Rendering: what replaces each Mapbox-only piece

Library: **MapLibre GL JS** (6.20.0; ES-module only since v6) and
**`pmtiles`** 4.5.0. Wiring: `const protocol = new Protocol();
addProtocol('pmtiles', protocol.tile)`. A source's url is
`pmtiles://https://<bucket>/basemap/<city>/<build>.pmtiles`. MapLibre
resolves no `mapbox://` URL and needs no token (removed in 2.0).

| Mapbox piece today | Replacement |
|---|---|
| Studio style importing Mapbox Standard, with globe and fog | A style JSON per city generated once from `@protomaps/basemaps` 5.7.2 (`layers('protomaps', namedFlavor('light'), {lang: 'en'})`), checked in and then hand-tuned: cycleways and paths stronger, motorways quieter. MapLibre has no `imports`/`slot`/Standard. Globe exists (v5+) if we want it; fog does not. |
| `loadOptimizedMapStyle` / `removeStyleData`: fetch from the Styles API, prune Studio route layers | Not run for a MapLibre city. Its style is ours and carries no Studio data to prune. |
| `offlineMapStyle()`, the grey fallback | Kept only as the "no extract saved yet" case. Once the extract is saved, the real style works offline. |
| Glyphs `mapbox://fonts/...`; our POI label font `DIN Offc Pro Medium` | Noto Sans PBFs from `protomaps/basemaps-assets`, copied to `public/basemap/fonts/`. The worker's public-file rule saves them. Prefetch the Latin ranges for each font stack the style uses (0–255, 256–511, 8192–8447) on the save step, so labels don't drop offline. The POI layer's `text-font` becomes `Noto Sans Medium`. |
| Sprite `mapbox://sprites/swuller/...` and Maki names `parking`, `information` in `OSM_POI_ICON_EXPRESSION` | The Protomaps v4 sprite, copied to `public/basemap/sprites/`. **It has no parking or information icon** (53 icons; checked live). Add the two Maki SVGs (CC0) with `map.addImage` at load. |
| Forward geocoder (`geocodeAddress`, Mapbox Geocoding v5) | **Delete it.** It is only a fallback for a `center-location` with an address and no coordinates. Attractions require latitude and longitude in Payload, and every static resource in both cities has them. No runtime geocoder is needed, online or off. If one ever is: Mapbox's terms allow address results on a non-Mapbox map (§2.7.2) but not POI results (§2.7.5). Nominatim forbids client-side autocomplete and caps at 1 req/s. Photon's public instance is fair-use. |
| Live DEM for the OSM elevation pane (`provider.dem`, Mapbox Terrain-RGB) | **Stays on Mapbox Terrain-RGB until step 9, for every city.** The pane's headline numbers come from `public/data/osm-elevation/`, measured on `trailMeasurementDem` (the `map-provider.ts` caveat). Those files are per US state, not per city, and `scripts/osm_trail_elevation.py` hard-codes the Terrain-RGB URL, so there is no per-city regeneration to do. In step 9 the pane moves to Mapterhorn (`https://tiles.mapterhorn.com/{z}/{x}/{y}.webp`, `encoding: 'terrarium'`, `tileSize: 512`, **`maxzoom: 13`**) with everything else. Its 512 px z13 matches the resolution of today's 256 px z14, and z13 covers both cities in full. Mapterhorn's z14 is partial around Bend, and `loadTerrainTile` turns a 404 into a `null` tile, so the pane would chart gaps. Commercial use and offline caching are allowed (mapterhorn.com/faq). |
| Ride elevation correction (`dem.ts` + `public/terrain/13`, Terrain-RGB, Chattanooga only) | Read the city's Mapterhorn z0–12 extract through the same chunked source (`getZxy`) and decode Terrarium. That gives Bend offline correction for the first time. Flag for the owner: those checked-in tiles were cut from Mapbox Terrain-RGB, and Product Terms §1.9 bars storing Licensed Map Content outside the allowed caching (§2.8.1: same device, 30 days). Replacing them retires that question. |
| `trailMeasurementDem` (server, global, Python scripts) | **Unchanged by this plan.** Moving it changes every trail's numbers. It is its own step with a full re-measure (de-mapbox.md phase 3). |
| Hillshade (comes with Standard today) | Optional `raster-dem` + `hillshade` layer on the same Mapterhorn extract, so it also works offline. |
| `mapbox-gl` imported in 20 files; `mapboxgl.accessToken` in 3 | One module, `src/lib/map-gl.ts`, exports the library for the city's provider kind via dynamic import. Code is typed against MapLibre's types. The overlap with Mapbox's is near-total for our surface (`Map`, `Marker`, `Popup`, `LngLatBounds`, sources, layers, expressions). The admin editors stay on Mapbox (satellite basemap; web only). |
| `.mapboxgl-*` selectors (5 in `map.css`, 3 in `globals.css`) | Duplicate each as `.maplibregl-*` while both libraries are live. |
| CSP `connect-src` for Mapbox | Per city: the R2 host, which serves the basemap and terrain extracts. `api.mapbox.com` stays for the pane's DEM until step 9, then gives way to `tiles.mapterhorn.com`. |

## Offline: how the extract is stored

### Constraints, checked

- **`Cache.put()` rejects a 206.** It is spec §5.4.5 step 6, and Chromium
  158 rejects it here with "Partial response (status code 206) is
  unsupported".
- **`cache.match()` ignores `Range`.** It returns the whole stored 200
  (spec "request matches cached item"; Chromium 158 here: 200, all
  1,048,576 bytes for a `bytes=0-9` request).
- **A worker can answer a range with a synthetic 206** built from
  `blob.slice()`. Chromium 158 here returned the correct 1000 bytes with
  `Content-Range`. This is what Workbox `workbox-range-requests` does.
  WebKit's known 206 bugs all involve media elements, but untested here.
- **`pmtiles` accepts a 200 only if `Content-Length` ≤ the requested
  length.** Otherwise it throws (`js/src/index.ts:459-466`). So a worker
  that answered a range with the whole saved file would break the map.
- **Today's worker would do exactly that** for a same-origin `.pmtiles`,
  on two paths. A ranged answer (206) is never saved, because `isSavable`
  requires a 200. But `register-sw.js` posts every same-origin resource the
  page loaded, and `saveUrls` then makes a plain GET of the whole file and
  saves it as a 200 in the asset cache. From then on, the "other public
  files" rule (stale-while-revalidate on any path with an extension)
  answers every ranged request with that saved 200. `save()` strips
  `Content-Length`, so `pmtiles` throws and the basemap is blank even
  online. The exclusion has to cover both `ruleFor` and `saveUrls` (one
  `null` from `ruleFor` does both).
- **MapLibre keeps no persistent tile cache** (its Cache API cache was
  removed in PR #2101). Only the HTTP cache and memory hold tiles, so the
  extract copy is the only offline layer.

### Design: a page-level chunked source

```text
OfflineExtractSource implements pmtiles.Source
  getKey()      → the exact URL after pmtiles://  (Protocol looks instances up by it;
                  a mismatch silently falls back to a FetchSource)
  getBytes(o,n) → chunks ⌊o/1MiB⌋..⌊(o+n-1)/1MiB⌋ all saved?
                    yes: read them from Cache Storage, slice, return
                    no:  FetchSource.getBytes(o,n) over the network
protocol.add(new PMTiles(new OfflineExtractSource(url)))
```

- **One module owns the offline copy**: `src/utils/offline-basemap.ts`.
  It saves, picks the build to use, and deletes builds it has replaced.
  The worker never cleans it up.
- **Saving** is a ranged download in 1 MiB chunks into the cache
  `<storageKeyPrefix>-basemap-<build>` (`bikechatt-basemap-20261203`). That
  is `SiteConfig.storageKeyPrefix`, the prefix every other device key
  already uses. Each ranged fetch answers 206, which
  `Cache.put` rejects, so each chunk's body is re-wrapped in a new `200`
  `Response` and keyed `<url>?chunk=<i>`. It is resumable, shows progress, and a tile read
  touches one or two chunks, never the whole file.
- **Why the page and not the worker:**
  - It needs no synthetic 206 in WebKit.
  - It works where a secure page has no worker, for example a browser that
    refuses to register one. `caches` exists only in secure contexts, so a
    dev build on plain http gets no offline basemap either way; the code
    must treat a missing `caches` as "not saved".
  - It keeps the rule that the worker never touches another origin.
  - It is unit-testable in Vitest with a fake `caches`.
- **The cache name must not start with `bikemap-`.** The worker deletes
  every `bikemap-*` cache it doesn't own on activate (`sw.js` activate
  handler). Neither city prefix does.
- **Worker change:** the first check in `ruleFor`, before any path rule,
  returns `null` for `*.pmtiles`. Placed later, a dev copy under
  `public/data/` would match the `/data/` rule (network first, saved by
  `saveUrls` as a whole file) and break in the same way. Glyphs and sprite live in `public/` and use the
  existing rule.
- **When to save:**
  - **Web:** automatically after the first map `idle` when
    `navigator.connection?.saveData` is not set, plus a "Save map for
    offline (25 MB)" control with progress in the sidebar.
  - **Expo app:** auto-save only on Wi-Fi. The native side reports the
    network type over the bridge; no protocol change beyond one field.
  - Then call `navigator.storage.persist()`.
- **Updating:** a new build is a new URL. Download it into a new cache in
  the background, keep the old one until the new one is complete, then
  delete the old one. The chunk count comes from the `HEAD` size, so a
  partial download is never read.
- **Which build the map uses** is decided at load, not taken from config
  as is. Use the configured build if it is fully saved or the device is
  online. Otherwise use the newest fully saved build for that city.
  Without this, a rider who goes offline mid-update opens a saved page that
  names the half-saved build and sees a grey map, while last month's
  complete copy sits unused.
- **Terrain:** the same source class serves the Mapterhorn extract for
  hillshade and ride correction.
- **Not chosen:**
  - **The worker serving ranges from one saved file:** whole-blob reads per
    tile in WebKit are unmeasured, and the synthetic 206 is untested there.
  - **Saving tiles as they are viewed:** it only covers what the rider
    already looked at, and the whole city is only 10–50 MB.
  - **OPFS:** `createWritable()` arrives in WebKit only with Safari 26, so
    it is absent from iOS 17–18 WKWebView.

### Quotas and eviction

| Where | Quota per origin | `persist()` | Eviction |
|---|---|---|---|
| iOS, our Expo app (WKWebView, non-browser app) | 15% of disk; 20% for all origins (WebKit `WebsiteDataStoreCocoa.mm:81-84`; WebKit blog "Updates to Storage Policy") | **Granted:** our host is in `WKAppBoundDomains`, and persist succeeds only for an app-bound domain at the top level (`NetworkStorageManager.cpp:933-966`) | LRU by origin under quota or system pressure. A persisted origin is skipped. App-bound domains are exempt from ITP's 7-day script-storage deletion (`ResourceLoadStatisticsStore.cpp:2961-2962`). |
| iOS Safari tab / Home Screen app | Safari: 60% (80% total). Home Screen: browser quotas | Not verified for Safari or Home Screen apps | **Safari tabs lose all script storage after 7 days without a visit (ITP).** Home Screen apps are exempt from that cap. Offline then degrades to today's grey map. |
| Android, Expo app (WebView) and Chrome | 60% of the volume (75% of an 80% pool; Chromium `quota_settings.cc`) | **WebView: always false** (`aw_permission_manager.cc:417-421`). Chrome: heuristic. | Best-effort. LRU eviction only when the pool or disk reserves are crossed. |

A 10–50 MB extract plus 9–78 MB of z0–12 terrain fits every quota above by
orders of magnitude. The low ends are Bend core, the high ends Bend's full
trail bbox; Chattanooga is 25 + 15 MB. The only realistic losses are iOS Safari's 7-day rule and
Android eviction when the phone is nearly full. Both fall back to today's
behaviour (grey background, our trails drawn) and re-save on the next
online launch.

### If the app gets a native map later

`@maplibre/maplibre-react-native` 11.5.2 (New Architecture only, Expo config
plugin, needs a dev build) on MapLibre Native, which reads `pmtiles://`
since Android 11.8.0 and iOS 6.10.0. The same extract file serves it:

- **Download it with `expo-file-system`** into the app's documents and
  point the style at `pmtiles://file://…`. It is one artifact for web and
  native, and needs no second tile pipeline.
- **`OfflineManager.createPack`** works against any style but downloads
  tile by tile into MapLibre's SQLite store. It suits a z/x/y server; our
  host is a single file, where the file itself is the pack.
- Mapbox Product Terms §2.9.1 make Mapbox's Mobile SDKs the exclusive means
  of using Mapbox in a mobile app. That bears on today's Mapbox GL JS
  inside the Expo WebView, and on the `@rnmapbox/maps` interim in the
  native README. **Owner to confirm with Mapbox.** It is a reason to switch
  the app's cities first.

## Migration order

Each step lands green on its own. Sizes: S ≈ a day, M ≈ a few days,
L ≈ a week or more.

| # | Step | Size | Visible change |
|---|---|---|---|
| 1 | **Delete the geocoder.** Remove `geocodeAddress`, `geocoderUrl` from `MapProviderConfig` and its CSP use, and the address-only branch of `Map.tsx`'s `center-location` handler. `LocationProps.address` stays, because it is display text. | S | None |
| 2 | **Provider kind.** `MapProviderConfig` becomes a union (sketch below). `src/lib/map-gl.ts` loads the library by kind. Types move to MapLibre's. CSS selectors are duplicated. Every city stays `kind: 'mapbox'`. The provider factory computes `kind` from one build-time list, `NEXT_PUBLIC_MAPLIBRE_CITIES` (comma-separated ids, empty by default). That list is the only switch. Add it to `.env.example`, and to the "Adding a city" notes in `CLAUDE.md`/`AGENTS.md`. | M | None |
| 3 | **Extract pipeline.** `scripts/basemap-extract.sh` (bbox or `--region` per city), R2 bucket with CORS, the monthly workflow that opens a bump PR. First extracts for both cities. | S | None |
| 4 | **MapLibre renderer.** The generated and tuned style, self-hosted glyphs and sprite, the Maki images, the `pmtiles` protocol, attribution. Behind `kind: 'maplibre'`, turned on by setting `NEXT_PUBLIC_MAPLIBRE_CITIES` in the Development and Preview environments only. It is one literal variable because Next inlines only literal `process.env.NEXT_PUBLIC_*` reads. Our layers already attach at runtime and port unchanged. Includes the visual pass on both cities. | L | Preview only |
| 5 | **Offline extract.** `OfflineExtractSource`, the save and update flow, the sidebar control, the `persist()` call, the worker's `.pmtiles` exclusion. Tests: chunk math, partial-download refusal, update swap, a Vitest `caches` fake, and the existing worker suite. | M | Preview: map offline |
| 6 | **Terrain.** A Mapterhorn z0–12 extract per city in the same pipeline, `dem.ts` reading it (Bend gains offline correction), and an optional hillshade layer on it. `provider.dem`, which drives the OSM elevation pane, stays on Mapbox Terrain-RGB (step 9). | M | Hillshade; Bend ride correction |
| 7 | **Switch Bend in production:** add `bend` to `NEXT_PUBLIC_MAPLIBRE_CITIES` for Production and redeploy. Its routes and trails are runtime sources already, and it has no Studio-baked routes. Watch the console and a week of use. | S | Bend basemap restyled, offline |
| 8 | **Import Chattanooga's remaining `studio` routes** into Payload geometry (`pnpm db:import:chattanooga-routes` imports the verified route shapefile), then switch Chattanooga. Remove `public/terrain/13` once `dem.ts` reads the extract. | M | Chattanooga likewise |
| 9 | **Later, separate:** give `scripts/osm_trail_elevation.py` (and the other two Python scripts) a DEM option: URL, encoding and tile size, read from one shared definition. Then move `trailMeasurementDem` and every city's `provider.dem` to Mapterhorn (`maxzoom: 13` at 512 px) together. Re-measure every trail and regenerate the per-state `public/data/osm-elevation/` files, so the pane's headline and chart share a DEM. Then end the bridge: remove the `kind: 'mapbox'` branch, `loadOptimizedMapStyle`/`removeStyleData`, `src/data/mapbox-style.ts`, the duplicated `.mapboxgl-*` selectors, the Mapbox CSP hosts, `NEXT_PUBLIC_MAPLIBRE_CITIES`, and `mapbox-gl` from the public bundle. The admin editors keep Mapbox for satellite imagery until there is an open alternative. | M | Trail numbers shift slightly |

Steps 1, 3 and 6's pipeline part can run in parallel with step 2. Step 4 is
where the time goes; most of it is the style.

### The city-by-city switch

```ts
// src/config/map-provider.ts
interface ProviderBase {
  dem: DemSource;                       // live elevation pane
  contentSecurity: { imgSrc: string[]; connectSrc: string[] };
}
interface MapboxProvider extends ProviderBase {
  kind: 'mapbox';
  styleUrl: string; styleApiUrl: string; accessToken: string;
}
interface MapLibreProvider extends ProviderBase {
  kind: 'maplibre';
  style: () => Promise<StyleSpecification>; // checked-in JSON, lazy-imported
  basemap: { url: string; attribution: string };   // the city's .pmtiles
  terrain?: { url: string; attribution: string };  // the city's DEM .pmtiles
  offline: { approxBytes: number };                // for the "Save map" label
}
export type MapProviderConfig = MapboxProvider | MapLibreProvider;
```

- `Map.tsx` awaits `loadMapLibrary(provider.kind)` before creating the map.
- Style loading branches once: `loadOptimizedMapStyle` for `mapbox`,
  `provider.style()` plus the offline source for `maplibre`.
- Everything after `load` (our sources, layers, markers, popups, selection,
  route arrows) is shared code.
- `editorBasemaps` and `trailMeasurementDem` stay outside the union because
  they are global.
- The embed follows its city's provider with no extra work.
- Rollback is removing the city from `NEXT_PUBLIC_MAPLIBRE_CITIES` and
  redeploying; the list is read at build time. A rider who switches cities
  offline gets the other library only if its chunk was saved earlier.

## Prototype

Throwaway scripts, not committed:

- The size tables came from a directory-only reader (see "Method" above);
  `pmtiles extract --dry-run` gives the same numbers with a maintained tool.
- The Cache API and worker range checks ran in headless Chromium 158 over
  the DevTools protocol. The page cached a 1 MiB file, then tried `put` of
  a 206 response and `match` with a `Range` header. Its worker answered a
  ranged `fetch` with a `blob.slice()` 206. Any page served from localhost
  can repeat them.

**Not run:** any WebKit check, MapLibre rendering of an extract, or a
device. The first thing step 5 should do is the same three checks in an
iOS 17 simulator's WKWebView, plus a chunk read timing.

## Open questions

- **Bend's offline region:** the core (≈ 9 MB) or every curated trail
  (≈ 49 MB)? A trail-hull `--region` is the likely answer; measure it in
  step 3.
- **§2.9.1 (Mapbox in a mobile app only through its SDKs)** and the
  checked-in Terrain-RGB tiles under §1.9: both are for the owner and
  Mapbox. Neither blocks this plan; both are resolved by it.
- **Style look:** the Studio style is a designed brand basemap. Budget the
  tuning in step 4 as design work, with before/after screenshots at three
  zooms for each city.
