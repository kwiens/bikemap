# Open Bike Map

<p align="center">
  <a href="https://bikechatt.com">
    <img src="https://img.shields.io/badge/%E2%96%B6%20Live%20Demo-bikechatt.com-2563EB?style=for-the-badge&labelColor=111827" alt="Live Demo: bikechatt.com" height="48">
  </a>
</p>

<p align="center">
  <a href="https://github.com/kwiens/bikemap/actions/workflows/test.yml">
    <img src="https://github.com/kwiens/bikemap/actions/workflows/test.yml/badge.svg" alt="Tests">
  </a>
</p>

An open-source trail and bike-route platform for any community. Browse curated road and greenway routes, hundreds of mountain bike trails with elevation profiles, real-time bike share availability, and record your own rides with GPS — all in a fast, mobile-first web app you can install to your home screen.

The included reference deployment is configured for [Chattanooga, TN](https://bikechatt.com), but the codebase is built so a new community can fork it, swap configuration and data, and ship.

<p align="center">
  <img src="public/screenshot-splash.png" alt="Open Bike Map main view" width="45%">
  <img src="public/screenshot-route.png" alt="Route selection view" width="45%">
</p>

## Make it yours

Open Bike Map is a fork-and-edit, not a rewrite. Everything a community controls is pulled out of the code into a small set of well-marked files:

- **`src/config/site.config.ts`** — branding (name, description, colors, PWA identity).
- **`src/config/map.config.ts`** — geography (Mapbox style, default view, GBFS feed, region).
- **`src/data/*`** — city configuration, seed metadata, shops, and bundled trail and attraction fallbacks.
- **`public/*`** — logos, icons, splash screens.

Add Postgres to publish curated routes and manage routes, trails, and attractions at **`/admin`**. The map also runs without a database and uses the configured trail and attraction fallbacks.

The full step-by-step is in **[docs/DEPLOYING.md](docs/DEPLOYING.md)**; the data-file contract is in **[docs/DATA.md](docs/DATA.md)**.

## Features

### For riders

- **Curated bike routes** — Published routes with descriptions, distance, and zoom-to-fit bounds. Curators can draw, snap, import, or link a trail in Payload. Legacy routes can explicitly use Mapbox Studio geometry.
- **Mountain bike trails** — 220+ trails in the reference deployment, grouped by recreation area and region, color-coded by difficulty, with per-trail elevation profiles.
- **Real-time bike share** — Live station availability via the [GBFS](https://gbfs.org/) standard, configurable per region.
- **Points of interest** — Attractions, bike shops, rentals, and local resources as toggleable map layers.
- **Live location & compass** — Tracks position and heading, with a smoothed compass heading derived from GPS readings.
- **Installable PWA** — Manifest, service worker, custom splash screens, and an in-app install prompt for iOS and Android.
- **Mobile-first UI** — Collapsible sidebar, touch-friendly controls, and resize handling that reflows the map.

### Ride recording

A full client-side GPS ride tracker:

- Start, pause, resume, stop with live distance, elapsed time, and elevation gain.
- Wake-lock keeps the screen on; accuracy gating discards bad GPS fixes.
- Elevation smoothing (EMA + dead-band + spike filtering) with optional DEM correction against Mapbox Terrain-RGB.
- **Crash recovery** — rides are checkpointed to IndexedDB and recoverable after a crash or tab close.
- **Background-gap detection** — recording pauses gracefully when GPS goes silent.
- Rides save locally to IndexedDB; browse history, view per-ride detail, and export as **GPX**.

### For curators / community maintainers

- **Two config files** drive geography and branding. [Data sources](docs/DATA.md) explains which content comes from Payload, checked-in files, or external feeds.
- **Trail tooling** — Python scripts extract trail geometry from a Mapbox tileset and sample elevation from Terrain-RGB to generate per-trail profiles. See [docs/DEPLOYING.md](docs/DEPLOYING.md).
- **GPX export** — download rides and routes as standard GPX 1.1 files.

## Architecture

Built on Next.js App Router with Mapbox GL JS for rendering. The map canvas is dynamically imported with SSR disabled because Mapbox is browser-only.

```
src/
├── app/                   Next.js App Router pages
├── components/
│   ├── Map.tsx            Main map orchestrator (init, markers, custom events)
│   ├── MapLegend.tsx      Sidebar container & state
│   ├── MapMarkers.tsx     Marker factories and MarkerManager
│   ├── RidesPanel.tsx     Ride recording controls and history
│   ├── WelcomeModal.tsx   First-run onboarding & ride-style preference
│   └── sidebar/           BikeRoutes, MountainBikeTrails, MapLayers,
│                          ElevationProfile, RideHistory, RideDetail, ...
├── config/
│   ├── site.config.ts     Branding / app identity
│   └── map.config.ts      Geo-specific configuration (Mapbox, GBFS, region)
├── data/                  Routes, trails, shops, POIs — see docs/DATA.md
├── hooks/                 useRideRecording, useWakeLock, useMapResize, useToast
├── utils/                 ride-stats, ride-storage (IndexedDB), dem (Terrain-RGB
│                          elevation correction), gpx, compass, map, format, ...
├── events.ts              Custom DOM event constants
└── lib/utils.ts           cn() — clsx + tailwind-merge

public/data/elevation/     Per-trail elevation JSON (per-city subdirs)
public/terrain/            Pre-cached DEM tiles (region-specific; see docs/DEPLOYING.md)
scripts/                   Python tooling for trails & elevation
```

## Tech stack

- **Framework**: Next.js 16 (App Router) + React 19
- **Map**: Mapbox GL JS 3
- **Styling**: Tailwind CSS
- **Icons**: Font Awesome, lucide-react
- **Storage**: IndexedDB (rides) and cookies (settings)
- **PWA**: Service worker + Web App Manifest
- **Tooling**: TypeScript, Vitest, Biome + ESLint, pnpm
- **Trail data pipeline**: Python (Mapbox vector tiles + Terrain-RGB)

## Getting started

Use the Node version in [`.nvmrc`](.nvmrc) and the pnpm version in [`package.json`](package.json). See the [development setup](CONTRIBUTING.md#development-setup).

```bash
git clone https://github.com/kwiens/bikemap.git
cd bikemap
pnpm install
cp .env.example .env.local         # add your Mapbox token — see .env.example
pnpm dev                           # http://localhost:3000
```

A free [Mapbox](https://account.mapbox.com/access-tokens/) public token is required for the map to render.

The `city` query parameter overrides hostname and environment selection for a
request, which makes it easy to exercise either configured city locally:

```text
http://localhost:3000/?city=chattanooga
http://localhost:3000/?city=bend
```

### Scripts

| Command | What it does |
|---|---|
| `pnpm dev` | Development server |
| `pnpm build` | Production build |
| `pnpm start` | Run production build |
| `pnpm test` / `pnpm test:run` | Vitest (watch / single run) |
| `pnpm check` | Lint, formatting, types, unused code, and lockfile checks |
| `pnpm lint:fix` | Apply lint and formatting fixes |

The Python trail-elevation pipeline is optional and documented in [docs/DEPLOYING.md](docs/DEPLOYING.md).

## Testing

Tests live next to source as `*.test.ts(x)` and run under Vitest with jsdom — covering GBFS integration, ride stats and storage, DEM correction, GPX building, compass smoothing, and sidebar components.

Use `mapSelectionHarness` from `src/test/map-selection.tsx` to test application reactions to map selection. Use a browser pointer action to verify Mapbox hit-testing.

## Deploying for your community

Fork the repo and follow **[docs/DEPLOYING.md](docs/DEPLOYING.md)** — it walks through Mapbox setup, the two config files, the `src/data/` content ([docs/DATA.md](docs/DATA.md)), brand assets, and deploying to Vercel or any Node host.

## Contributing

Pull requests welcome — see **[CONTRIBUTING.md](CONTRIBUTING.md)** for dev setup and conventions, and the [Code of Conduct](CODE_OF_CONDUCT.md). For larger changes (new capabilities, a new community deployment, pipeline changes), open an issue first.

## Future work

### Native app wrapper for the App Store and Google Play

Open Bike Map installs to the home screen as a Progressive Web App and ships custom splash screens. Map tiles and live content require a network connection.

The app is a thin Expo (React Native) shell around the existing web app, in [`native/`](native/README.md), shipping the same codebase to the iOS App Store and Google Play alongside the web PWA. It hosts the map in a WebView and provides what the web can't do well: accurate GPS, a reliable keep-awake, the device compass, and native share sheets. The map asks for those over a small JSON bridge — see [`docs/guides/native-shell.md`](docs/guides/native-shell.md) for the contract — and falls back to the Web APIs anywhere the shell doesn't provide them. The web app stays the source of truth; the shell is mechanical. It has not shipped to the stores yet, and background GPS for long rides with the screen off is the main piece still to build.

### Other things on the roadmap

- **In-app community switcher** — let riders select a city in the UI. Deployments already support hostname routing and the city query override.
- **Cloud ride sync (opt-in)** — rides are local-only today; an optional account would sync history across devices.
- **Heatmaps from recorded rides** — anonymized aggregate to surface which informal connectors riders actually use.

## Dedication

This project is dedicated to the memory of our friend and collaborator Yoseph. In his honor, consider donating to [Yoseph's Bikes](https://www.whiteoakbicycle.org/yoyobikes) to help children access the joy of riding.

## License

GNU GPL v3 — see [LICENSE](LICENSE).

## Acknowledgments

- The Chattanooga cycling community for route curation, trail data, and feedback
- [Bike Chattanooga](https://bikechatt.com) for bike-share infrastructure
- [SORBA Chattanooga](https://www.sorbachatt.org/) and the trail builders behind the regional MTB network
- [iFixit](https://www.ifixit.com) for supporting open-source community projects

---

Built for community trail networks, everywhere.
