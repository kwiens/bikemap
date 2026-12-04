# Repository Guidelines

This file provides guidance to AI coding agents when working with code in this repository.

## Start here

| If you are changing | Start with | Verification |
|---|---|---|
| Public map, route arrows, or layer selection | [selection store](src/components/map-selection.tsx), [Map.tsx](src/components/Map.tsx), [map utilities](src/utils/map.ts), [route arrows](src/utils/route-arrows.ts), [typed events](src/events.ts) | Map utility tests and a browser check of map and sidebar selection |
| Map sidebar or ride panel | [MapLegend.tsx](src/components/MapLegend.tsx), [RidesPanel.tsx](src/components/RidesPanel.tsx), [layout store](src/hooks/useLayout.ts) | Adjacent component and layout tests, including a narrow viewport |
| Embeds or multi-city links | [Embed page](src/app/(frontend)/embed/page.tsx), [URL options](src/utils/embed.ts), [deep links](src/hooks/useUrlDeepLink.ts), [city config](src/config/map.config.ts) | Embed page, snippet builder, and deep-link tests |
| Admin geometry or snapping | [Editor entry points](docs/guides/osm-trail-editor.md#editor-entry-points), [routing graph](src/payload/routing/graph.ts), [editor controller](src/payload/routing/editor-controller.ts) | Geometry editor and routing tests, plus save/reopen and basemap switching |
| Payload fields, reads, or seed data | [Collections](src/payload/collections), [public readers](src/payload/read), [migrations](src/migrations/index.ts), [data sources](docs/DATA.md) | Affected reader or hook tests and migration checks |
| GPS, compass, wake lock, or sharing | [Platform contracts](src/platform/types.ts), [location tracking](src/hooks/useLocationTracking.ts), [ride recording](src/hooks/useRideRecording.ts), [native protocol](docs/guides/native-shell.md) | Platform and hook tests. Native behavior also needs a host app |
| Deployment or CI | [Deployment guide](docs/DEPLOYING.md), [build policy](scripts/ci-build-policy.ts), [test workflow](.github/workflows/test.yml) | `pnpm check`, `pnpm test:run`, and an isolated build |

## Commands

```bash
pnpm dev          # Start development server at localhost:3000
pnpm build        # Build for production
pnpm test         # Run tests in watch mode
pnpm test:run     # Run tests once
pnpm check        # Run ESLint, Biome, TypeScript, Knip, and the lockfile dedupe check
pnpm lint:fix     # Auto-fix ESLint and formatting issues
pnpm dedupe:check # Verify the lockfile has no avoidable duplicates
```

Content backend (Payload + OSM — see below):

```bash
pnpm db:up              # Start local Postgres via docker compose
pnpm db:migrate         # Apply migrations
pnpm db:seed:attractions # Import Chattanooga and Bend attractions once
pnpm db:seed:bend       # Import Bend's trails and Casual routes
pnpm db:seed:bend-routes # Sync only Bend's 8 Casual routes (also runs on deploy)
pnpm db:seed:chattanooga-routes # Sync 5 legacy Studio-backed route rows
pnpm generate:types     # Regenerate src/payload-types.ts after a collection change
pnpm generate:importmap # Regenerate the admin import map after adding a component
```

## Git & GitHub

Use `gh` CLI for GitHub operations:

```bash
gh pr create --title "Title" --body "Description"  # Create PR
gh pr view [number]                                 # View PR details
gh pr edit [number] --body "New description"        # Edit PR
gh pr merge [number]                                # Merge PR
gh pr list                                          # List open PRs
gh issue list                                       # List issues
gh issue view [number]                              # View issue details
```

GitHub posts written by an agent start with `🤖` alone on the first line. This
applies to issue and pull-request bodies, comments, reviews, and review-thread
replies. Do not add the marker to commits, titles, or file contents.

Pull requests get an automatic Claude code review, an architecture review,
and a generated architecture summary in the description; `@claude` in a PR
or issue asks Claude for help. The review instructions and setup live in
[`.github/claude/README.md`](.github/claude/README.md).

## Architecture

This is a Next.js App Router application displaying an interactive Mapbox map of bike routes, trails, and resources. It is **multi-city**: Chattanooga, TN ([bikechatt.com](https://bikechatt.com)) and Bend, OR (ridebend.org) run from the same codebase, selected per-request by hostname (or `NEXT_PUBLIC_CITY_ID` in development).

### Project Structure

```
src/
├── app/                    # Next.js App Router pages (/, /about, /export)
├── components/
│   ├── Map.tsx            # Main map orchestrator (init, markers, custom events, GPS)
│   ├── MapLegend.tsx      # Sidebar container with state management
│   ├── MapMarkers.tsx     # Marker factory and MarkerManager class
│   ├── RidesPanel.tsx     # Ride recording controls + history panel
│   ├── WelcomeModal.tsx   # First-run onboarding & ride-style preference
│   ├── PwaInstallPrompt.tsx
│   └── sidebar/           # Sidebar components
│       ├── BikeRoutes, MountainBikeTrails, MapLayers(Section), BikeNetworkLayer
│       ├── AttractionsList, BikeResourcesList, BikeRentalList (LocationList shared base)
│       ├── ElevationProfile.tsx  # Bottom elevation pane (trails, OSM ways, rides)
│       ├── RideHistory.tsx, RideDetail.tsx
│       ├── SidebarCard.tsx, ToggleSwitch.tsx, a11y.ts (pressableProps)
│       ├── types.ts       # Shared interfaces
│       └── index.ts       # Barrel export
├── config/
│   ├── map.config.ts      # Per-city geo config + city resolution (hostname/env)
│   ├── map-provider.ts    # Per-city map vendor endpoints (style, DEM, geocoder, CSP)
│   └── site.config.ts     # Per-city branding (name, URL, theme, storage prefix)
├── data/
│   ├── cities/            # THE city registry: types.ts (CityData contract),
│   │   │                  # index.ts (cityDataById + activeCityData)
│   │   ├── chattanooga/   # Chattanooga CityData (arrays live in top-level src/data/*)
│   │   └── bend/          # Bend CityData + data files
│   ├── geo_data.ts        # Barrel over activeCityData — components import from here
│   ├── mapbox-style.ts    # What the shared Studio style bakes in (style-owned layers)
│   ├── bike-routes|bike-resources|local-resources.ts  # Types + Chattanooga data
│   ├── map-features.ts    # Attraction display type and icon choices
│   ├── mountain-bike-trails(.data).ts  # MTB types/constants + Chattanooga trail array
│   ├── trail-metadata.ts  # Rating→color palette (trailColor) + GIS name metadata
│   ├── osm-trails.ts      # Nationwide OSM trails layer constants
│   ├── bike-network.ts    # Classified bike-network overlay constants
│   ├── ride.ts            # Ride recording types
│   └── gbfs.ts            # Live bike share API integration (station + free-bike)
├── hooks/                 # useRideRecording, useLocationTracking, useKeepAwake,
│                          # useLayout, useMapEvent, useMapResize, useToast
├── platform/              # Device services behind interfaces (GPS, keep-awake,
│   ├── types.ts           # compass) — see "Platform services" below
│   ├── context.tsx        # PlatformProvider / usePlatform (default: web)
│   ├── position-watch.ts  # One shared, ref-counted GPS stream
│   ├── web/               # Browser implementations
│   └── native/            # React Native WebView bridge (page side)
├── utils/
│   ├── map.ts             # Map layer plumbing, selection, bounds, geocoding
│   ├── elevation-tiles.ts # Shared DEM decode (Terrain-RGB/Terrarium), tile URL + math
│   ├── dem.ts             # Ride elevation correction (pre-cached z13 tiles)
│   ├── osm-elevation.ts   # OSM trail elevation (live z14 tiles + precomputed)
│   ├── ride-stats.ts, ride-storage.ts (IndexedDB; use usePlatform().rides), gpx.ts, compass.ts
│   ├── request-hostname.ts # Server-side hostname resolution (shared by layout/manifest/about)
│   └── format.ts, settings.ts, string.ts, svg.ts, html.ts
├── events.ts              # MAP_EVENTS — all custom DOM event names
└── lib/utils.ts           # cn() — clsx + tailwind-merge
```

### Multi-City Architecture

- **`src/data/cities/types.ts`** defines `CityData` — the contract for what a city provides (routes, resources, MTB trail config, regionFor, optional `bikeNetworkUrl`/`bikeRoutesUrl`).
- **`src/data/cities/index.ts`** registers cities in `cityDataById` and exposes `activeCityData`.
- **City resolution** happens in `map.config.ts`: `resolveActiveCityId()` checks the hostname against `NEXT_PUBLIC_CITY_HOST_MAP`, falling back to `NEXT_PUBLIC_CITY_ID`, then Chattanooga. `parseCityId` derives valid ids from `cityConfigs` keys — adding a city to the registry is sufficient. Server components (`layout.tsx`, `manifest.ts`, `about/page.tsx`) resolve per-request via `getRequestHostname()`; client code binds `activeCityData` at module load (works because the map is client-only).
- **Style ownership** (`src/data/mapbox-style.ts`): the shared Mapbox Studio style is Chattanooga's. `hiddenStyleLayerIdsFor(city)` computes which style-baked route layers a city must hide (everything it doesn't own) — a new city never imports another city's data. `loadOptimizedMapStyle` removes the orphan TPL layer and its dedicated tileset before map creation, removes Studio route data for cities with their own runtime route source, and drops the style's imported Mapbox Standard basemap, which the classic layers paint over and which more than doubled the layers drawn each frame (`removeOverdrawnBasemapImports`). `hideStrayStyleLayers` is the visual fallback when that style fetch fails; the unmodified style URL then still draws Standard.
- **Per-city static data** lives under `public/data/<city>/` (GeoJSON) and `public/data/elevation/<city>/` (per-trail elevation JSONs — city-scoped so same-named trails can't collide).
- Adding a city: extend `CityId`, add a `MapConfig` + `SiteConfig`, create `src/data/cities/<city>/`, register it in `cityDataById`, add the hostname to `NEXT_PUBLIC_CITY_HOST_MAP`, and provide `public/data/<city>/` assets. `MapConfig.provider` (`src/config/map-provider.ts`) holds the city's map-vendor endpoints: style, Styles API, token, browser DEM, geocoder, and CSP hosts. Every city uses `mapboxProvider()` today. Still shared or Mapbox-only: `trailMeasurementDem` and `editorBasemaps` (global), the Studio style's Mapbox Standard import (dropped at runtime by `removeOverdrawnBasemapImports`, but still in the style itself), `mapbox://` glyphs and sprite with Maki icon names, `mapbox://` source handling in `utils/map.ts`, and the Terrain-RGB tiles in `public/terrain/13`.
  For the Expo app, add the city to `native/cities.json` (name, slug, bundle id — permanent once published — and the URL production answers on), add `<city>-*` profiles to `native/eas.json`, then run `BIKEMAP_CITY=<city> eas init` in `native/` and paste the printed id into `easProjectId`. `src/config/native-app.test.ts` fails until `cities.json` covers every site city with a matching name, colour and host.

### Core Data Flow

1. **Page Entry** (`src/app/(frontend)/page.tsx`): Reads CMS trails, routes, and attractions on the server, then renders `HomeClient.tsx`, which dynamically imports Map with SSR disabled
2. **Map Component** (`src/components/Map.tsx`): Main orchestrator that initializes Mapbox, manages markers, and handles custom events
3. **Data Sources** (`src/data/`):
   - `geo_data.ts`: barrel re-exporting the **active city's** static config (`bikeResources`, route/network URLs, and trail-layer config). Published routes and trails reach the map through `route-source.ts` and `trail-source.ts`. Published attractions are read by `src/payload/read/attractions.ts` and passed to the map and sidebar as props.
   - `gbfs.ts`: live bike share data (station-based for Chattanooga, free-bike/Veo for Bend — a discriminated `GBFSConfig` union)

### Map selection and events

`src/components/map-selection.tsx` owns the active route, trail, area, OSM way,
or saved ride. The public page and embed each mount a `MapSelectionProvider`.
Read the snapshot with `useMapSelection()`. Use `useMapSelectionStore()` to
select a feature or clear it with `select(null)`. The Mapbox map subscribes
once its layers are ready. The store loads a saved ride once for the map,
profile, and history, and applies asynchronous ride and OSM results only while
their selection is still current.

Use custom DOM events on `window` for transient commands and notifications. **All event names live in `src/events.ts` (`MAP_EVENTS`) and every payload shape in `MapEventDetails`** — never use string literals, and never call `new CustomEvent` / `addEventListener` for these directly. Use the typed helpers:

- `dispatchMapEvent(MAP_EVENTS.X, detail)` — the detail is checked against `MapEventDetails`; detail-less events take one argument.
- `onMapEvent(MAP_EVENTS.X, (detail) => …)` — returns the unsubscribe function (return it from a `useEffect`, or collect several for a manual teardown).
- `useMapEvent(MAP_EVENTS.X, handler)` (`src/hooks/useMapEvent.ts`) — subscribes for a component's lifetime and reads the latest handler through a ref, so callers pass a plain closure and never re-register.

Adding an event means adding its name to `MAP_EVENTS` **and** its detail type to `MapEventDetails`.

**Panel layout is not event-mirrored state.** Which side panel is open lives in one store, `src/hooks/useLayout.ts`: components read it with `useLayout()` and change it with `setSidebarOpen` / `setRidesPanelOpen` / the `toggle*` helpers. The store keeps the two panels mutually exclusive, persists the sidebar only for a deliberate toggle (`persist: true`), and dispatches `sidebar-toggle` / `rides-panel-toggle` itself. Never keep a local copy of this state fed by those events — that is the duplication the store replaced. `MapLegendProvider` seeds it per mount with `useSeedLayout` (cookie, or the embed option). Viewport checks go through `isMobileViewport()`, and panels dismiss on a phone via `useOutsideTap`.

The full set:

| Event | Purpose |
|-------|---------|
| `layer-toggle` | Show/hide a layer: `attractions`, `bikeResources`, `bikeRentals` (radio-style markers), `osmTrails`, `bikeNetwork` |
| `center-location` | Pan map to a location (and open its popup) |
| `sidebar-toggle` | Sidebar opened/closed — dispatched by the layout store (`src/hooks/useLayout.ts`); the map resizes on it |
| `elevation-hover` | Elevation chart hover — moves the map hover marker |
| `location-update` | GPS fix — recenter / elevation-pane location dot |
| `ride-style-chosen` | Welcome modal preference — selects default sidebar tab |
| `ride-recording-start/stop/update` | Ride recorder lifecycle → live map track |
| `rides-panel-toggle` | Rides panel opened/closed — dispatched by the layout store |
| `toast` | Show a toast via the map's toast host |
| `map-ready` | Map fully initialized (also sets `window.__mapReady` for late listeners) |


### Marker System

`MapMarkers.tsx` provides factory functions for different marker types and a `MarkerManager` class for bulk operations. Markers are pre-created at init but only added to map when their layer is toggled on.

### Map Styling

Route display metadata comes from Payload and is keyed by stable layer IDs such as `riverwalk-loop-v3-public`. Each Route explicitly chooses imported geometry, a linked Trail, or a legacy Mapbox Studio layer. Chattanooga's imported Riverwalk geometry comes only from Payload; its same-named Studio layer must stay disabled even when the database is unavailable or unseeded.

### Mountain Bike Trails

The MTB trails layer contains 220+ trails identified by the `Trail` feature
property. The checked-in fallback metadata (`mountainBikeTrails`) lives in
`src/data/mountain-bike-trails.data.ts`; Payload replaces it at runtime after a
city is seeded.

#### Chattanooga regional GIS → Payload

Chattanooga's main regional layer no longer renders from a custom Mapbox
tileset. Its permitted `Chattanooga_Regional_Trails_4` shapefile is converted
from NAD83 / UTM zone 16N to WGS84 GeoJSON by
`scripts/prepare_chattanooga_trails.py`:

```bash
python -m venv .venv && source .venv/bin/activate
pip install -r scripts/requirements.txt
python scripts/prepare_chattanooga_trails.py /path/to/Chattanooga_Regional_Trails_4.shp
pnpm prepare:chattanooga-measurements
pnpm db:seed:chattanooga
```

The converter writes `public/data/chattanooga/trails.geojson`, grouping source
pieces into one `MultiLineString` per raw `Trail` value and merging
`public/data/chattanooga/trails-supplemental.geojson`. That data-only supplement
contains the six permitted Godsey Ridge lines absent from the regional
shapefile and the connector omitted from its multipart Cherokee Trail record;
their coordinates came from checked-in elevation profiles that were originally
sampled from the legacy Mapbox layer. The seed matches all 224 curated rows and
stores geometry as `geometrySource: 'imported'`.
`prepare:chattanooga-measurements` uses the same `measureParts` implementation
as Payload to regenerate summary metadata and the city-scoped static profiles
from those exact 224 lines. The seed imports the prepared profile alongside
each line; never seed after changing the GeoJSON without regenerating these
artifacts first.

Both public GeoJSON files are **deprecated transition artifacts staged for
removal**. Payload is authoritative. Keep them only while they provide the
fresh-database seed input and runtime outage/unseeded fallback. Remove them,
their converter plumbing, and `geojsonFallbackUrl` together once a
database-native bootstrap replaces the seed input and the map has an explicit
database-outage experience.

Production deploys run committed Payload migrations before the new code goes
live. Migration `20260919_223908_backfill_chattanooga_supplemental_trails`
backfills the six supplemental lines and profiles into existing Chattanooga
rows and their latest Payload versions. It preserves both records if either
copy's geometry source is already `edited`. Migration
`20260921_152202_repair_cherokee_trail_geometry` similarly repairs only the
known two-part Cherokee geometry and preserves diverged or curator-owned rows.
The city seed remains the repeatable full import for a new or rebuilt database.
Raw-SQL migrations skip the hooks that expire the public trail cache, so a
migration that changes trail rows must also set
`PUBLIC_TRAIL_CACHE_DATA_VERSION` (`src/payload/cache/public-trails.ts`) to its
name; otherwise the new build serves cached pre-migration trails for a day.

`ensureMtnBikeSource(map)` attaches `MTN_BIKE_SOURCE_ID` as GeoJSON, reads
`/api/map/trails?city=chattanooga`, and falls back to the checked-in GeoJSON if
the database is unavailable or unseeded. `initMtnBikeLayers` filters every
name-based source to the curated trail list, so retired/non-MTB source features
cannot appear as unselectable gray lines.

The legacy Godsey Ridge layer (`Godsey Ridge Trails`, source-layer
`LineStrings`) is still baked into the Mapbox Studio style, but is hidden at
runtime because those six trails now render from the database-backed GeoJSON
with the rest of Chattanooga's trails.

To inspect the database-backed layer in Chrome DevTools:

```js
__map.getSource('mtb-trails-source')
__map.getLayer('mtb-trails')
[...new Set(__map.querySourceFeatures('mtb-trails-source')
  .map(f => f.properties.Trail))].sort()
```

The older elevation-generation script still reads the historical Mapbox vector
tileset as an offline input. That constant is local to
`scripts/add_trail_elevation.py`; it is no longer a runtime map dependency.

#### Generating Elevation Profiles

The script `scripts/add_trail_elevation.py` fetches trail geometry from Mapbox Vector Tiles and samples elevation from Terrain-RGB tiles.

```bash
# Generate elevation for a single trail
python scripts/add_trail_elevation.py --trail "Trail Name"

# Generate elevation for all trails
python scripts/add_trail_elevation.py
```

**Important**: Short trails (under ~0.5 mi) may not appear at the default z12 zoom level. The script retries at z14 for missing trails, but very short trails may require z15. When running the script for a single trail and it reports "not found", fetch the geometry manually at z15 with an expanded bounding box covering the trail's area (see the script source for `extract_all_trails(zoom, bbox)`).

The script outputs:
- `public/data/elevation/chattanooga/{slug}.json` — per-trail elevation profile (distance, gain, loss, min, max, coordinate samples). Elevation JSONs are city-scoped: Bend's live in `public/data/elevation/bend/` (written by `scripts/build_bend_trails.py`), and the client fetches from `elevationBasePath` (`geo_data.ts`).
- Updates `src/data/mountain-bike-trails.data.ts` — summary stats (distance, elevationGain, elevationLoss, elevationMin, elevationMax)

#### Adding a new curated trail

Create a Trail in Payload, select its city and trail complex, then pick OSM
ways and refresh the preview or draw/import a line. Save and publish the
reviewed geometry. Follow the [editor guide](docs/guides/osm-trail-editor.md)
for editing and the [GIS import guide](docs/guides/chattanooga-gis-import.md)
for Chattanooga seed and fallback updates.

### Nationwide OSM Bike Trails

A toggleable nationwide bike-trails layer sourced from the OpenStreetMap US
[tile service](https://openstreetmap.us/our-work/tileservice/). It is separate
from the curated Chattanooga MTB/route layers and off by default.

- Constants live in `src/data/osm-trails.ts`; the tileset is attached at runtime
  via `ensureOsmTrailsSource(map)` in `utils/map.ts` (same pattern as the MTB
  tileset — it is **not** in the Mapbox Studio style). We pass the TileJSON URL
  (`https://tiles.openstreetmap.us/vector/trails.json`) so Mapbox picks up zoom
  bounds (z0–14) and the "© OpenStreetMap contributors" attribution for free.
- The `trail` source-layer carries OSM tags. `OSM_BIKE_TRAIL_FILTER` selects
  bike-relevant ways: `bicycle` in {yes, designated, permissive}, OR a present
  `mtb:scale` tag (MTB singletrack often lacks an explicit bicycle tag), OR
  `highway=cycleway`. Lines are colored by `mtb:scale` difficulty, with a white
  casing for legibility, and inserted beneath the curated MTB layer.
- It toggles independently of the marker layers (it's a vector line layer, not a
  marker group): the "Nationwide trails" switch in the MTB **Trails** tab
  (`MapLegend`) dispatches `layer-toggle` with `layer: 'osmTrails'`; `Map.tsx`
  flips visibility via `setOsmTrailsVisible`.
- Trail POIs come from the `trail_poi` source-layer as a single symbol layer
  (`OSM_POI_LAYER_ID`, `minzoom 12`). `OSM_POI_FILTER` keeps trailhead parking
  (`amenity=parking`) and information points (`tourism=information`); the icon is
  picked per-category from the Mapbox style's built-in **Maki** sprite (`parking`
  / `information`) — no custom sprite/spreet step. It shares the trails toggle
  via `setOsmTrailsVisible`.
- A transparent wide layer (`OSM_TRAILS_HIT_LAYER_ID`) provides the tap
  target. `osmTrailAtPoint` (`utils/map.ts`) collects the way across loaded
  tiles. `Map.tsx` checks curated features first, then selects the OSM line.
  The map draws the highlight immediately and the selection store publishes
  the elevation profile when it is ready.

#### Precomputed length + elevation

OSM trail tiles carry no length or elevation. The elevation **pane** always
needs a per-point profile (which precompute doesn't store), so its chart is
built from real-time terrain sampling (`buildOsmElevationProfile`). But a batch
tool precomputes the aggregate stats (length + gain/loss/min/max) offline per
region (sharded for an eventual nationwide run); when a region file covers the
clicked way, those stats drive the pane's **headline numbers** (via
`pointsToElevationProfile`'s `stats` override) — so both paths are supported.

- **Tool**: `scripts/osm_trail_elevation.py`. Geometry comes from the **Overpass
  API** (not the vector tiles — Overpass gives full-resolution ways + real OSM
  ids that match the tileset's `OSM_ID`, and one query beats tens of thousands of
  z14 tile requests for a whole state). The Overpass query mirrors
  `OSM_BIKE_TRAIL_FILTER`. Elevation comes from Mapbox Terrain-RGB at z14, run
  through a Python port of `computeElevation` (`src/utils/ride-stats.ts`) so the
  precomputed numbers match the client's on-demand fallback. Overpass needs a
  `User-Agent` header (else HTTP 406). Responses and terrain tiles are disk-cached
  (`scripts/.osm_cache/`, `scripts/.tile_cache/terrain14/`, both gitignored) so
  reruns are cheap and a national run is resumable. The two stages are throttled
  separately: per-way terrain sampling runs across `--workers` threads (default
  3 — Mapbox tolerates concurrency; the tile cache is thread-safe with per-tile
  locks), but Overpass fetches default to `--overpass-workers 1` + `--polite-sleep
  3` because concurrent/bursty Overpass requests get the client IP rate-limited or
  temporarily blocked. Raise `--overpass-workers` only against a private/self-hosted
  Overpass instance, never the public endpoint.

  ```bash
  python scripts/osm_trail_elevation.py --region oregon          # one state
  python scripts/osm_trail_elevation.py --bbox=-124.6,41.9,-116.4,46.3 --region-name oregon
  python scripts/osm_trail_elevation.py --region all             # every US state (long!)
  # If the local IP is blocked, route just the Overpass queries through another
  # host via SSH (key auth); elevation still samples Mapbox locally. The query
  # travels over stdin, so its brackets/quotes never hit a shell:
  python scripts/osm_trail_elevation.py --region tennessee --overpass-ssh user@host.example.com
  # Or point at a different Overpass endpoint entirely:
  python scripts/osm_trail_elevation.py --region tennessee --overpass-url https://HOST/api/interpreter
  ```

  A built-in `US_STATE_BBOX` table covers all 50 states + DC (padded boxes —
  slight overspill into neighbors is fine). The bbox is split into `--cell-deg`
  (default 0.5°) Overpass cells; ways are deduped by OSM id.

- **Output** (`public/data/osm-elevation/`):
  - `<region>.json` — `{ region, name, bbox, generatedAt, count, trails }` where
    `trails` maps `"<osmId>"` → `[lengthMeters, gain, loss, min, max]` (meters,
    compact arrays). One file per region.
  - `index.json` — manifest of `{ region, name, bbox, file }`, upserted on every
    run so files accumulate across regions.

- **Client**: `lookupPrecomputedElevation(osmId, lng, lat)` in
  `src/utils/osm-elevation.ts` loads the manifest once, then lazily loads + caches
  the region file(s) whose bbox covers the clicked point and looks up the way id.
  `osmTrailAtPoint` (`utils/map.ts`) passes any hit to
  `buildOsmElevationProfile(lines, name, token, precomputed)` so the precomputed
  totals become the pane's headline stats; on a miss the totals are computed from
  the real-time samples instead.

### Platform services (GPS, keep-awake, compass)

The map runs in a browser and inside the Expo app in `native/` (a React Native
WebView), where the native side provides GPS, keep-awake, the compass and the
share sheet. `native/` is its own package with its own pnpm root, lockfile and
checks (`cd native && pnpm check`); the root `pnpm check` ignores it, and its
own [`AGENTS.md`](native/AGENTS.md) and [`README.md`](native/README.md) cover
building it. Everything that touches a device capability goes through
`src/platform/`:

- **`types.ts`** defines the contracts: `GeolocationService`, `PositionWatch`,
  `KeepAwakeService`, `HeadingService`, `HapticsService` (silent in a
  browser), bundled as `PlatformServices` with a
  `kind: 'web' | 'native'`. Fixes are the app's own `PositionFix`, never a DOM
  `GeolocationPosition`; errors are `'permission-denied' | 'unavailable' |
  'timeout'`.
- **`web/`** wraps the Web APIs. Nothing outside `src/platform` may call
  `navigator.geolocation`, `navigator.wakeLock` or listen to
  `deviceorientation` directly.
- **`usePlatform()`** (`context.tsx`) returns the services. Without a provider
  the stable facade selects its backend on the first device action, so a late
  host announcement after render does not lock in browser services. The Expo
  shell supplies `injectedJavaScriptObject.bikemap` (or legacy
  `window.__bikemapNative`) before that action. The page talks over the WebView message
  channel (`src/platform/native/`, protocol in `protocol.ts`, host-side
  contract in [`docs/guides/native-shell.md`](docs/guides/native-shell.md));
  anything else is the browser. Change `protocol.ts` and that guide together.
  A capability the host doesn't claim keeps its web implementation.
  Shell-only page behaviour keys off `isInsideNativeShell()`: the
  `html[data-native-shell]` touch rules in `globals.css`, and `page/ready`
  (`announcePageReady`), which lets the app hold its splash until the map
  has drawn.
- **`positions` is one shared, ref-counted GPS stream.** `useLocationTracking`
  (the dot, follow-me and compass mode) and `useRideRecording` both subscribe
  to it, so recording never starts a second watch. The first subscriber
  starts the hardware, the last stops it. `positions.requestFix()` returns a
  one-off fix without broadcasting it — a cached coarse fix paints the dot on a
  cold start but must never become a ride track point.
- **The stream decides when GPS is gone** (`isFatalPositionError`) and passes
  `isFatal` to every subscriber's `onError`. A denied permission is fatal;
  `unavailable` is fatal only before the first fix (no provider). After a
  fix it is a transient loss of signal — iOS reports a tunnel or bridge that
  way and keeps the watch running — so tracking hides the dot and the
  recorder keeps recording. Don't let a subscriber classify errors itself:
  one that joined later would disagree with the stream.
- **Saved rides go through `usePlatform().rides`** (`RideStoreService`), never
  `saveRide` / `loadRide` / `renameRide` / `deleteRide` from
  `utils/ride-storage.ts` directly: inside an app that claims `rides` the
  host is the store of record and IndexedDB is its mirror
  (`platform/native/rides.ts`; "Saved rides" in
  `docs/guides/native-shell.md`). The in-progress checkpoint functions stay
  in `ride-storage.ts`. The saved shapes (`RecordedRide`, `RideSummary`) live
  in `platform/types.ts`, because the host may import only `src/platform`.
- **`ride-totals.ts`** holds the recording rules shared with the Expo app
  (accuracy limit, segment gap, auto-pause, distance), which folds its
  background fixes into lock-screen time and distance. `useRideRecording`
  takes its constants from there; `useRideRecording.parity.test.ts` fails
  if the page and the app would show a rider different numbers.
- **`useKeepAwake(active)`** holds the platform's screen lock; holders are
  counted, so tracking and recording can each hold it.
- **A file handed to the app** (a GPX opened with it or shared to it) reaches
  the page through `usePlatform().fileImport`, as untrusted bytes, and is
  parsed by `parseGpx` (`src/utils/gpx.ts`). Extend that service for any
  other incoming file rather than adding a second path; see "Imported files"
  in `docs/guides/native-shell.md`.
- The GPS watch starts on the first explicit opt-in (locate button or Record),
  never on map load, and stays on for the life of the map once started so a
  rider can turn following off and still see where they are.

### Mapbox UI Overlays

`MapboxMap` renders the absolute map container and its controls as siblings.
Follow the existing stacking order in `Map.tsx`, `MapLegend.tsx`, and
`RidesPanel.tsx`. Route arrows render inside the Mapbox canvas container
with pointer events disabled so route hit-testing stays on the map canvas.

### Embed Mode (`/embed`)

The map can be framed on third-party sites via `<iframe src="https://bikechatt.com/embed?...">`. `EmbedSnippetBuilder` (`src/components/embed/`) takes its routes, trails, and available layers as a prop from `embedBuilderConfig()` (`src/utils/embed-options.ts`), resolved server-side from the request hostname — it must never import `@/data/geo_data`, which binds the active city at module load and so resolves to the default city during SSR. It is the self-serve setup form — a Casual/MTB choice, an always-visible live preview, collapsed advanced controls, and a copy-paste snippet — rendered in two places: the **About page** (the canonical place partners are pointed at) and `/embed/demo`, a mock partner page showing the embed in context. It renders no heading of its own, so each host page supplies its own; it validates `center` with the embed's own `parseCenter` so the form can't accept a value the map would drop.

- **Everything is URL-driven.** `parseEmbedOptions` / `buildEmbedSearch` in `src/utils/embed.ts` are the single encoder/decoder for the supported params (`mode`, `sidebar`, `route`, `trail`, `center`, `zoom`, `layers`). Never rely on cookies or `localStorage` in embed mode — browsers drop the settings cookie (no `SameSite=None`) and partition storage inside a third-party frame. Anything that also needs a decoded param (e.g. `useUrlDeepLink`) takes it as an argument rather than re-reading the query string, so there is exactly one decoder.
- **`layers` keeps at most one marker layer.** `attractions` / `bikeResources` / `bikeRentals` (`MARKER_LAYERS`) are a radio group in the map — `handleLayerToggle` hides the others when one is shown — so `parseLayers` keeps only the first of them and drops the rest; `bikeNetwork` is an independent line overlay and may accompany it. The snippet builder mirrors this with a radio group so a partner cannot generate an impossible combination.
- **Embed mode loads one route family.** Casual embeds skip `ensureMtnBikeSource` / `initMtnBikeLayers` / `ensureOsmTrailsSource`, keeping trail tile traffic off the critical path. MTB embeds attach that stack and suppress Casual route data and interactions.
- **`EmbedProvider` / `useEmbed()`** (`src/components/EmbedContext.tsx`) is how `Map.tsx` and `MapLegend.tsx` learn they are embedded. Outside `/embed` the context defaults to `isEmbed: false`, so the main app never branches on it. In embed mode: the host fixes the Casual or MTB section, there is no in-frame route-family pill, the sidebar is closed by default, there is no `RidesPanel` / `WelcomeModal` / `PwaInstallPrompt`, settings never write cookies, and an `EmbedAttribution` "Open in …" link overlays the map.
- **Framing headers** come from `embedHeaders()` in `src/utils/embed-headers.ts`, wired into `next.config.ts`. `/embed` — that exact path, not a prefix — gets `frame-ancestors` from the `EMBED_ALLOWED_ORIGINS` env var (unset = any site); every other path, `/embed/demo` included, gets `frame-ancestors 'self'`. The two `source` patterns must stay mutually exclusive: Next appends the headers of every matching rule and browsers intersect multiple CSPs, so an overlap silently applies the stricter one and blanks the frame. `EMBED_ALLOWED_ORIGINS` is read at **build** time, so changing it needs a redeploy. The Mapbox token's URL restriction keeps working because the iframe document's origin is ours.
- **Partner snippet requirements:** `allow="geolocation; fullscreen; gyroscope; accelerometer; magnetometer"` for locate-me/compass, and an explicit height (the snippet uses `aspect-ratio`). `public/register-sw.js` skips registration inside frames.
- CORS is not involved: the iframe runs on our origin, so tile/GBFS/data fetches are unchanged. Parent↔iframe control, if ever needed, is a `postMessage` adapter over `MAP_EVENTS` with an origin check.

### Offline (service worker)

`public/sw.js` lets the site and the Expo app open with no signal after one
online launch: pages and our trail, route and elevation data are network
first with a saved fallback, hashed build files cache first. It never
touches another origin (Mapbox's terms forbid caching its tiles), so
offline the map draws on `offlineMapStyle()`. `OfflineBanner` shows the age
of what the rider sees (`CityContent.readAtMs`). Rules, freshness policy and
the iOS App-Bound Domains requirement: [`docs/guides/offline.md`](docs/guides/offline.md).
The worker is plain JavaScript tested by `tests/service-worker.test.ts`. To
retire it, ship a worker that unregisters itself, never a 404.

### The map-ready handshake

`src/utils/map-ready.ts` owns the `window.__mapReady` flag. Anything that must act "once the map exists" calls `onMapReady(cb)`, which runs the callback immediately if the map is already up and otherwise waits for `MAP_READY` — returning an unsubscribe suitable for a `useEffect`. `Map.tsx` calls `setMapReady()` on init and **`clearMapReady()` on teardown**: the flag describes the current map instance, and a stale `true` makes listeners on a remounted tree (Strict Mode's double-mount, Fast Refresh) dispatch into a torn-down map having skipped the listener that would have recovered them. Don't read or write `window.__mapReady` directly.

## Code Style

- Do not include "Co-Authored-By: Claude" in commit messages
- Use `function` keyword for pure functions and components
- Prefer interfaces over type aliases; avoid enums (use maps)
- Use functional components; minimize `use client`
- File order: exported component → subcomponents → helpers → static content → types
- Use existing icon libraries (Font Awesome or lucide-react) - don't add new ones
- Directories use lowercase-dash naming
- Include units in names when the unit is not obvious (`retryDelayMs`,
  `distanceMeters`) and phrase booleans as questions (`isLoading`, `hasRoute`).
- Prefer precise domain verbs and nouns. Do not create catch-all `Utils`,
  `Helpers`, or `Managers` when a narrower responsibility can be named.
- Comments explain constraints and why a choice exists; do not narrate code that
  is already clear from its names and structure.
- State the bound for data-dependent loops. Batch independent network or
  database work, avoid accidental serial round trips, and fetch only the fields
  a caller needs.

### Dependency hygiene

- Pin direct dependencies and dev dependencies to exact versions. Let
  Dependabot make version changes explicitly rather than widening manifest
  ranges.
- Keep `@types/node` on the same major as the Node runtime in `.nvmrc`.
- After changing dependencies, run `pnpm install`, `pnpm dedupe`, and
  `pnpm dedupe:check`; commit the resulting lockfile.

### Styling with Tailwind CSS

All component styling uses Tailwind utility classes. The only remaining custom CSS is in `map.css` for Mapbox DOM-API elements (markers, popups, location dots) that cannot be styled with Tailwind.

- **Use `cn()` from `@/lib/utils`** (clsx + tailwind-merge) for conditional classes: `className={cn('base-classes', condition && 'conditional-classes')}`
- **Tailwind 4 is configured in CSS** — there is no `tailwind.config.ts`. Brand colors and custom animations live in the `@theme` block of `src/app/(frontend)/globals.css` (`--color-*`, `--animate-*` plus the `@keyframes` inside `@theme`).
- **Global CSS goes in `@layer base`.** Utilities live in `@layer utilities`, and any unlayered rule beats every layered one regardless of specificity — an unlayered reset silently overrides `p-*`/`m-*` everywhere.
- **Translate utilities set the `translate` property, not `transform`.** A keyframe that animates `transform` composes with `-translate-x-1/2` instead of replacing it, so don't repeat the centring offset inside the keyframe.
- **The admin's Tailwind (`src/app/(payload)/tailwind.css`) is unlayered and inline-themed** so it beats Payload's `@layer payload-default` styles without colliding with Payload's own `--color-blue-*` variables. It scans only `src/payload/components`.
- **Use standard Tailwind colors** (e.g., `text-gray-500`, `bg-red-500`). App brand colors are available as `app-primary` and `app-secondary`.
- **Dynamic values** that can't be expressed as Tailwind classes (e.g., computed widths from JS) can use `style={{}}` for that single property. Everything else should be Tailwind.
- **SidebarCard** (`src/components/sidebar/SidebarCard.tsx`) is a shared card component with a `colorTheme` prop (`blue | green | purple | gray`) used across AttractionsList, BikeResourcesList, BikeRentalList, and InformationSection.

## Testing

### Unit Tests

Tests are in `*.test.ts` or `*.test.tsx` files adjacent to their source files. Run with `pnpm test:run`.

Coverage spans ~90 test files: map utilities (`src/utils/map.test.ts`), config/city selection (`src/config/map.config.test.ts`), GBFS (`src/data/gbfs.test.ts`), ride recording/stats/storage (`src/hooks/useRideRecording.test.ts`, `src/utils/ride-*.test.ts`, `src/utils/elevation-accuracy.test.ts`), elevation (`dem`, `osm-elevation`, `gpx`), location tracking and the platform services (`src/hooks/useLocationTracking.test.tsx`, `src/platform/**`), and components (`MapLegend`, `RidesPanel`, sidebar components). `src/components/Map.tsx` itself has no tests; its GPS, compass and recording glue lives in tested hooks.

### Mapbox Testing Limitations

**Synthetic events don't trigger Mapbox layer clicks.** Mapbox's internal event system requires real user interactions to detect clicks on map layers. When testing:
- You cannot programmatically click on route lines using `MouseEvent`
- In component tests, use `mapSelectionHarness` from `src/test/map-selection.tsx` to select a route or trail through the same store the map uses.
- The Chrome DevTools MCP server can take screenshots but cannot trigger Mapbox layer events

### Browser Testing

Use Chrome DevTools MCP server for visual verification:
- Take screenshots to verify UI state
- Click on DOM elements (sidebar buttons work)
- Dispatch custom events to test event handlers
- Cannot test direct map layer interactions (requires manual testing)

## Content Backend (Payload + OSM)

**The public map reads trails from Payload**, falling back to the TypeScript data
in `src/data/` when there is no database — so the app still runs without one. Full guide:
[`docs/guides/osm-trail-editor.md`](docs/guides/osm-trail-editor.md). Rationale
and spike results:
[`docs/adr/0001`](docs/adr/0001-admin-ui-and-content-backend.md).

Payload 3 runs inside this Next app (admin at `/admin`, config at
`src/payload.config.ts`).

**The core idea: by default a trail does not own its geometry.** It stores the
OSM ways it rides on (`osmIds`). The editor resolves them through Overpass into
an unsaved preview; after a curator reviews it, the `resolveTrailGeometry`
`beforeChange` hook validates and measures that exact line on save without
fetching OSM again. `distance` and the elevation fields are always read-only —
they are measured from the line, never typed.

Trails and routes share `GeometryMapEditor`. Trails use **Pick ways** to
preview a replacement from OSM ids. **Move points**, **Draw**, **Follow trail**,
and **Route** edit the current line and flip a trail to
`geometrySource: 'edited'`. The CMS then owns the geometry and derives
measurements with the same `measureParts` used for OSM previews. The ordinary
Save button persists the reviewed geometry. See the
[editor entry points](docs/guides/osm-trail-editor.md#editor-entry-points)
for the controller and tests behind each tool.

- `src/payload/osm/overpass.ts` — fetch full-resolution ways by id (retry/backoff)
- `src/payload/osm/assemble.ts` — join ways end to end; report gaps, never drop
- `src/payload/osm/geometry.ts` — parse and validate GeoJSON `geom`
- `src/payload/osm/terrain.ts` — terrain sampling via `sharp` (Node has no canvas)
- `src/payload/osm/measure.ts` — distance/bounds/elevation, shared by both paths
- `src/payload/osm/build.ts` — orchestrates the OSM path
- `src/payload/components/TrailMapEditor.tsx` — binds the shared geometry editor to trail fields
- `src/payload/read/trails.ts` — reads trails back out for the public map
- `src/payload/collections/Routes.ts` + `src/payload/read/routes.ts` — Casual
  route records and the public map read path. A route is either built on the
  map (`composed`, the default — see "Route editor" below), owns imported or
  drawn geometry, selects a same-city Trail and reuses its current measurements, or
  explicitly names a legacy Mapbox Studio layer that has not been migrated.
  Casual reads Routes only; linking a Trail is how a curator exposes it there
  without duplicating its line. Use
  `pnpm db:import:chattanooga-routes` rather than committing generated route
  GeoJSON. Bend's seed derives its eight imported routes directly from the
  committed bike-network source.
- `src/payload/routing/` + `components/RouteMapEditor.tsx` — the route editor.
  A curator clicks waypoints; each leg is routed over a graph of the city's
  published trails plus OSM roads and paths, so two waypoints on one trail take
  just the stretch between them. See "Route editor" below.
- `src/payload/collections/Attractions.ts` + `src/payload/read/attractions.ts` —
  editable point listings for the public map and embeds. Run
  `pnpm db:seed:attractions` to import the bundled cities once. Make subsequent
  changes in Payload admin.
- `src/payload/globals/Theme.ts` + `read/theme.ts` — admin appearance, editable
  at `/admin/globals/theme` and injected by the admin layout
- `src/payload/collections/{Organizations,TrailAreas}.ts` — the options behind
  the steward and trail-complex dropdowns. **Both are admin labels only**:
  "Steward" sits over the slug `organizations` and the field `organization`,
  as "trail complex" sits over `trail-areas`/`recArea`. Renaming either slug
  would mean a migration plus a sweep through the seeds and the read path. The sidebar hierarchy is
  **region → trail complex → trail**; "trail complex" is an admin **label**
  only, the slug/table stay `trail-areas` and the app field stays `recArea`
- `src/payload/collections/{TrailRatings,TrailKinds}.ts` — the difficulty and
  type vocabularies, also curated. See "Rating and kind are data" below
- `scripts/seed/{bend,chattanooga}.ts` — one script per city; their pipelines
  differ (Bend has OSM-referenced geometry; Chattanooga imports an archived GIS
  snapshot without osmIds), and **only Bend is seeded by default**

**How the public map gets its trails and routes.** `src/app/(frontend)/page.tsx` is a
server component: it calls `getCityContent()` (`src/payload/read/city-content.ts`),
which reads every published object type through Payload's Local API in parallel
(a typed function call, no HTTP hop) and returns one `CityContent` bundle.
`HomeClient` hands it to `publishCityContent()` (`src/data/city-content.ts`)
during render. Trail and route consumers use `src/data/trail-source.ts` and
`src/data/route-source.ts`, both built on `src/data/content-store.ts`.
Attractions travel as props to marker consumers. The page resolves its
city from the request hostname, so it reads `headers()` and renders per
request. The trail summaries and GeoJSON use separate 24-hour Data Cache
entries that collection hooks expire after content edits. `/api/map/trails`
also sends `Cache-Control: max-age=60, stale-while-revalidate=3600`, so
existing clients may serve one stale response while they refresh after an
edit. **Scripts can't expire those entries:** their saves run outside Next,
where `revalidateTag` throws (the hook logs that once per run and carries on).
Bulk scripts pass `DEFER_PUBLIC_TRAIL_CACHE_EXPIRY` in the write's `context`
and expire the cache once at the end by signing in as an admin and calling
`POST /api/trails/expire-public-cache`: `pnpm cache:expire-trails --
--site-url=<site>`, or `--site-url` on `pnpm backfill:elevation`. Not a
shared secret: production's `PAYLOAD_SECRET` is a sensitive Vercel variable
that nobody can read back.

**Adding a Payload object type to the public map** (trailheads, events, …):

1. Add a collection and a `src/payload/read/<type>.ts` reader that never
   throws. If the reader goes through `unstable_cache` (as the trail readers
   do), also add `afterChange` / `afterDelete` hooks that revalidate its tag —
   see `src/payload/cache/` — or the admin's edits won't show for 24 hours.
   `getCityRoutes` is uncached; pick deliberately.
2. Add the list to the bundle in `src/data/city-content.ts` and read it in
   `getCityContent`. `FullCityContent` requires every list.
3. Pass the list to its consumers as a prop, as attractions do. For content
   used by Mapbox callbacks across components, follow the existing trail
   and route stores and subscribe where consumers cache derived state.

If an embed mode renders the new type, add its reader to `embed/page.tsx`.
Each embed loads the content it renders.

Things to know before touching it:

- **Never `import { mountainBikeTrails }`** — call `getMountainBikeTrails()`
  from `@/data/trail-source`. A `const` binding captures the checked-in data at
  import time and never sees the database rows. Anything derived from the list
  must be built lazily and invalidated via `onMountainBikeTrailsChange` — see
  the `trailByName` / `osmIdOwner` lookups in `utils/map.ts`.
- **The public trail readers never throw.** No `DATABASE_URL`, an unreachable
  database, or an empty result all return an empty list, and
  `setMountainBikeTrails` ignores an empty list so the checked-in data stays in
  place. Preserve that — losing the CMS must not take the public map down.
- **Bulk writes must pass `context: { skipOsmRebuild: true }`** so prepared OSM
  geometry and measurements can be imported directly instead of being rejected
  for lacking an interactive preview. Trails with `geometrySource: 'imported'`
  are skipped anyway.
- **The elevation chart prefers the database, with a city-scoped static fallback.**
  The pane fetches `/api/map/elevation/<slug>?city=<city>`, serving the profile
  measured on the trail's last save. A miss falls back to
  `public/data/elevation/<city>/<slug>.json`, which keeps charts working for
  unseeded Chattanooga deployments and installations without a CMS. Keep the
  city in both lookups so same-named trails cannot collide. Chattanooga's seed
  imports its prepared profiles directly; `pnpm backfill:elevation` measures
  any trail that still has geometry but no profile, without touching Overpass.
- **Multi-part lines are measured by continuous section.**
  `elevationLayout` (`osm/elevation-sections.ts`) joins parts only at
  coincident points — an end meeting another part's end, or a point partway
  along it, where that part is cut — and orders the resulting sections for
  display. `measureParts` samples each section independently so gaps
  contribute neither distance nor climbing. Changing ordering can change gain
  and loss.
- **Branches are measured but not charted.** Greenways and trail systems
  branch: a spur leaves the middle of the line. Each connected group is charted
  along its longest route through its junctions, and every piece off that
  route is a branch: counted in distance, climbing, bounds and the GPX
  download, carried in the profile's `branches`, never drawn. Charted, a spur
  sat after the line's end behind a cliff — Mouse Creek Greenway Phase 3's
  showed up 2,000 ft late, 53 ft below. Smoothing is centred and narrows at a
  line's ends (`smoothAltitudeSegment`); a one-sided window averaged short
  pieces flat and put steps where pieces meet. After changing any of this,
  regenerate the static artifacts with `pnpm prepare:chattanooga-measurements`,
  ship the new Chattanooga measurements as a refresh migration (see
  `20261203_234102_refresh_chattanooga_elevation_branches`), and refresh
  database-owned lines with
  `pnpm backfill:elevation -- --city=<city> --force --site-url=<site>`.
- **`computeElevation`'s spike filter needs a run cap.** It replaces readings
  further than `ELEVATION_SPIKE_THRESHOLD` (25 m) from a running EMA. On a
  sustained climb the EMA lags by about `step * (1-alpha)/alpha`, and on a ~30%
  grade that lag alone crosses the threshold with no spike in the data. Because
  the filter holds its reference while rejecting, it could never catch up — one
  rejection 7% into O'Leary Mountain flatlined the remaining 92% of the trail
  and reported 449 ft of climbing on a trail that gains 3,200. Rejections are
  now capped at `ELEVATION_SPIKE_MAX_RUN` consecutive samples, after which the
  series is taken at face value. Don't remove the cap, and don't "simplify" the
  reject branch to advance the EMA from the substituted value — that is a no-op
  that reads like an update.
- **`slug` and `displayName` derive from `trailName`.** `DerivedTextField` fills
  them in live in the admin form, and the field `beforeValidate` hooks
  (`derivedFrom` in `Trails.ts`) do the same for REST, the seeds, and scripts —
  so `required` isn't a trap for anything that isn't the form. Both only ever
  fill a **blank**: display names are routinely deliberately different, and
  `slugify('Tiddlywinks (Upper)')` is `tiddlywinks-(upper)` against a stored
  `tiddlywinks-upper` whose static elevation file is named after it. Overwriting
  on open would break charts by looking at a page.
- **Route editor (`geometrySource: 'composed'`).** The editor writes only the
  route's `plan` (waypoints + routed legs, `routing/plan.ts`);
  `resolveRouteSource` derives `geom`, `distance`, and `bounds` from it on
  every save, so never accept those from the client for a composed route.
  Things to know:
  - **The controller** (`routing/editor-controller.ts`) owns the plan, undo/redo,
    ordered pending clicks, and asynchronous routing. `RouteMapEditor` binds it
    to Payload and renders Mapbox layers and markers. Keep document state in
    the controller; its immutable leg identities reject stale routing results.
    `dispose` invalidates pending work; `activate` supports React's effect replay.
  - **Routing primitives are shared** with the trail tracer: `shortest-path.ts`,
    `segment-snap.ts`, `segment-index.ts`, and `geometry.ts` under `routing/`.
    Keep costs and stitching in `graph.ts` and strict OSM topology in
    `osm/trail-network.ts`. The spatial index caps geographic expansion at 256
    cells and scans existing segments for longer lines or larger searches.
  - **The graph** (`routing/graph.ts`) joins OSM ways by shared node ids and
    our curated trails by *stitching*: any dead end within `STITCH_METERS` of
    another line is connected to it. Chattanooga's GIS trails share no nodes
    with OSM, so without stitching they are islands. Edge cost is length ×
    `COST_FACTORS` (trails cheapest, primary roads dearest — discouraged,
    never excluded; motorways and trunks are not fetched at all).
  - **The network comes from Overpass in fixed 0.04° cells** through the
    admin-only `GET /api/routes/network?cell=x,y`, cached per server instance
    for six hours. Every cell is a query against the public instance, which
    sheds load (504) after a burst, so keep cells large and requests few —
    don't shrink `ROUTE_CELL_DEG` or widen `LEG_MARGIN_DEG` casually.
  - **Snapping prefers a curated trail** within `TRAIL_SNAP_PREFERENCE_METERS`
    of the nearest line, because OSM often maps the same trail a few meters
    off ours and the route should ride on (and be named for) our trail.
  - **A route is a snapshot.** Editing a trail does not move routes built
    along it; reopen the route and move a waypoint to re-route.
  - The enum default is a function (`() => 'composed'`) on purpose: Postgres
    can't use an enum value as a column default in the transaction that adds
    it.
- **There is one user role: admin.** Everyone signed in can edit everything.
  Keep writing access rules as `req.user?.role === 'admin'` rather than
  `Boolean(req.user)` — that way a second role added later starts with no
  permissions and is granted them deliberately, instead of silently inheriting
  write access everywhere. `cityScoped` on Trails and the `city` field on a user
  are dead code today and kept for the same reason; the `city` field unhides
  itself once a non-admin role exists.
- **Rating and kind are data, not enums.** Both are `relationship` fields onto
  the `trail-ratings` / `trail-kinds` collections, so a curator can add a grade
  or a trail type without a deploy. Consequences worth knowing:
  - **Colour and icon come off those rows**, derived on read by `appearanceFor`
    (`src/payload/read/appearance.ts`) — the kind's colour wins when set (how
    greenways stay green at any difficulty), the rating's otherwise. Recolouring
    a grade in the admin repaints every trail with it; nothing stores a colour.
  - **`trail.rating` is still the app's plain string**, the row's `value`, with
    `'unrated'` flattened to `''` as it always was. `value` is the stable key —
    `name` is a label a curator may reword at any time, so never match on it.
  - **Anything keyed by rating must have a fallback.** A trail can now arrive
    carrying a grade the code has never seen; `shapeFor` in `MountainBikeTrails`
    is the pattern (a bare `TRAIL_SHAPE[rating]` miss collapsed the swatch).
  - **The defaults live in `src/data/trail-vocabulary.ts`** and are seeded by the
    migration, because the relationship is required — an empty vocabulary is a
    database you cannot create a trail in. `loadVocabulary` in `scripts/seed/`
    re-creates any that are missing and leaves existing rows untouched.
  - **Migrating this pair needs a backfill.** The generated migration drops the
    enum columns outright, which would blank every trail's rating and kind; the
    committed one seeds, backfills, *then* drops. Same trap as `trail-areas`.
- **Group trails with `regionOf(trail)`** (`@/data/trail-region`), never
  `regionFor(recArea)` directly. Trail areas carry an editable `region`;
  `regionOf` prefers it and falls back to the city's hardcoded `REGION_MAP`, so
  calling `regionFor` straight bypasses anything set in the admin.
- **The trail form's tabs must stay unnamed.** A named tab nests its fields
  under that key in the document *and* the database, so naming one renames every
  column and breaks the seeds, the read path, and the public map — for a layout
  change. After touching the form run `pnpm db:migrate:create`; it should say
  "No schema changes detected". Nav groups are **Trails / Lists / Settings**,
  and `geometrySource` lives in the sidebar so it stays visible from every tab.
  (The `vocabulary` in `loadVocabulary` / `defaultVocabularyId` /
  `trail-vocabulary.ts` is the data-model term and is unrelated to the nav
  label — don't rename those to match.)
- **`getTrailSummary` never throws**, same rule as the public trail readers and
  `getThemeCss` — it feeds the dashboard, which is the first page after signing
  in, so an exception there locks everyone out over a decorative panel. An
  unreachable database renders `—`, never `0`. Note one count is done in JS on
  purpose: `osmReport` is a plain `json` column and `osmReport.warnings.0`
  compiles to a jsonb path Postgres rejects.
- **Theme the admin with CSS variables, never Payload's selectors.** Defaults
  live in `src/app/(payload)/custom.css`; the DB-backed overrides come from the
  Theme global. Class names like `.btn__content` are internals that move between
  releases. `--theme-elevation-*` resolves to a `--color-base-*` scale that dark
  mode *inverts*, so retinting that ramp themes both modes at once.
- **`getThemeCss` falls back to the default palette on read errors.** It
  emits CSS variables from validated hex colors. `getFrontendThemeCss`
  applies the same saved palette to the public app.
- **The project is ESM** (`"type": "module"` — Payload 3's CLI requires it). New
  root config files must be ESM or `.cjs`.
- **There is no root `src/app/layout.tsx`, on purpose.** Payload's `RootLayout`
  renders its own `<html>`/`<body>`, so a shared root layout would nest a second
  `<html>` inside it — which silently breaks the admin (inputs stop responding
  to clicks). The public app lives in `src/app/(frontend)/` with its own layout,
  Payload in `src/app/(payload)/`. **Don't add a layout at `src/app/`.**
- **Metadata files stay at `src/app/`**, not in a route group: `favicon.ico` and
  `manifest.ts` 404 from inside `(frontend)` because Next resolves them from the
  app root.
- **Never add a route at `/api/<collection-name>`.** Payload mounts its REST API
  at `/api/<collection>`, so such a route silently shadows that collection's
  list endpoint.
- **Geometry is stored as plain `jsonb`, deliberately.** It is a cache rebuilt
  from OSM, not a source of truth, so there is no PostGIS column. If spatial
  querying is ever needed, ADR-0001 records the cheap way to add it (a generated
  column) — don't hand-write a Drizzle `customType`.
- **Overpass is a shared community endpoint.** It rate-limits (429) and sheds
  load (504) routinely. The client retries with backoff; don't script bulk
  requests against the public instance.
- **Ordinary saves never rebuild OSM geometry.** The trail editor's refresh
  action calls the preview endpoint, renders the returned line, and marks that
  exact reviewed geometry for the save hook. A changed `osmIds` list without a
  matching preview is rejected. This keeps Overpass latency and upstream
  changes out of the save transaction and prevents a curator from publishing a
  line they never saw.
- **Payload runs collection `beforeChange` hooks *before* field `validate`.** A
  field validator only ever sees what the hooks returned, so a server-side check
  that must not be bypassed belongs in the hook — that's why
  `resolveTrailGeometry` parses `geom` itself and throws a `ValidationError`.
  The field's `validate` still runs in the browser, which is its real job.
- **`push` is off**; the schema changes only through `pnpm db:migrate:create`.
  Re-run `pnpm generate:types` after any collection change and commit both.
- **Re-run `pnpm generate:importmap`** after adding or renaming an admin
  component, or Payload won't find it.
- **`use-geometry-editor-map.ts` owns the map lifecycle.** It creates the
  map and tools, reinstalls their layers on `style.load`, and disposes them on
  unmount. `GeometryMapEditor` owns geometry, undo, and Payload writes. The
  lifecycle hook reads the latest callbacks without rebuilding the map.
  Pointer-rate updates render directly to Mapbox, Terra Draw, or the live
  distance DOM node.
- **Completed line edits use editor-owned history.** `edit-history.ts` holds
  geometry and ownership snapshots. Terra Draw's mode history handles the
  unfinished stroke, and `route-tool.ts` handles unfinished snapped clicks.
- **Picked OSM ways are inputs to a preview.** The line becomes editable
  after refresh. Compare coordinates in `readBack` before committing because
  selecting a feature also emits Terra Draw changes.
- **Right-click removes a vertex and Delete removes the selected piece in
  Adjust line.** Use Select points for explicit multi-point deletion. See
  `terra-draw-gestures.test.ts` for the adapter behavior.
- **Terra Draw features must carry `properties.mode`**, and `addFeatures`
  *returns* rejections instead of throwing (`{ valid: false, reason: 'Mode
  property does not exist' }`). Miss either and the line silently never enters
  the store — nothing renders or is grabbable, with nothing logged. Handles also
  only appear on a **selected** feature, hence the auto-select on entering Move
  points.
- **`draw.start()` must only run from `map.on('style.load')`.** The Mapbox
  adapter calls `addSource`/`addLayer` with no style-loaded guard, so starting it
  earlier throws `Style is not done loading` and takes the whole trail form down.
  `style.load` also fires after every `setStyle`, which discards the adapter's
  layers — `mountDraw` stops and restarts it there and re-adds the line.
- **Generated, lint-excluded**: `src/payload-types.ts`, `src/migrations/`,
  `src/app/(payload)/admin/importMap.js`.

## Configuration & Secrets

- Mapbox credentials belong in `.env.local`; see `.env.example` for required keys.
- Never commit secrets or `.env.local` to version control.
- `DATABASE_URL` and `PAYLOAD_SECRET` are only needed for the content backend.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
