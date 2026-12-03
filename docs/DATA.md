# Data files

Seed metadata and checked-in trail fallbacks live in `src/data/` as typed
TypeScript arrays. Published trails, routes, and attractions come from Payload,
while other content can remain explicitly configured to use static files or
Mapbox Studio layers. Payload-owned route geometry has no implicit Studio
fallback.

The TypeScript interfaces define the data contract. Fields typed as
`IconDefinition` use icons from `@fortawesome/free-solid-svg-icons`.

| File | Export | What it is |
|---|---|---|
| `bike-routes.ts` | `bikeRoutes: BikeRoute[]` | Curated road / greenway routes |
| `mountain-bike-trails.data.ts` | `mountainBikeTrails: MountainBikeTrail[]` | MTB trail manifest — the array you edit |
| `mountain-bike-trails.ts` | types, `REGION_MAP`, `regionFor` | Trail types & region logic; re-exports the array |
| `bike-resources.ts` | `bikeResources: BikeResource[]` | Bike shops & repair stations |
| `map-features.ts` | `MapFeature`, icon options | Attractions display type and icons |
| `local-resources.ts` | `localResources: LocalResource[]` | Community resource links |
| `gbfs.ts` | — | Live bike-share API client (no static data) |

Client code uses `@/data/geo_data` for active-city static config and
`@/data/route-source` or `@/data/trail-source` for published summaries.
Server code passes an explicit city to the Payload readers.
The MTB trail array lives in its own `mountain-bike-trails.data.ts` so the
3,000-line literal doesn't bury the types and region logic.

## BikeRoute (`bike-routes.ts`)

The TypeScript route arrays supply import metadata. The page reads published
Casual summaries from Payload on the server. The browser loads drawable lines
from `/api/map/routes?city=<city>`. A Route may select a same-city Trail, in
which case the read path uses that Trail's current geometry, distance, and
bounds. Chattanooga's five not-yet-migrated routes explicitly select their
existing Studio layers; their cards still come from Payload.

| Field | Type | Notes |
|---|---|---|
| `id` | `string` | Must equal the GeoJSON feature `id` or Mapbox Studio layer ID |
| `name` | `string` | Display name |
| `color` | `string` | Hex; should match the layer's color in Studio |
| `description` | `string` | Sidebar copy |
| `icon` | `IconDefinition` | Font Awesome icon |
| `defaultWidth` | `number` | Line width in px |
| `opacity` | `number` | 0–1 |
| `distance` | `number` | Miles |
| `kind?` | `ride \| greenway \| path \| trail` | Editorial route classification |
| `featured?` | `boolean` | Show the route in the Casual sidebar |
| `isDirectional?` | `boolean` | Draws direction arrows on the selected route. Off by default: set it only for loops ridden one way. Seeds apply it to new Route records only, and curators change it in the admin |
| `reverseDirection?` | `boolean` | Flips the arrows on a directional route |
| `defaultBounds?` | `[swLng, swLat, neLng, neLat]` | Zoom-to-fit fallback when runtime bounds aren't available |
| `bounds?` | `mapboxgl.LngLatBounds` | Computed at runtime — do not hand-author |

## MountainBikeTrail (`mountain-bike-trails.data.ts`)

| Field | Type | Notes |
|---|---|---|
| `trailName` | `string` | **Must equal the `Trail` feature property** in the trail tileset |
| `displayName` | `string` | Human-friendly name |
| `recArea` | `string` | Recreation-area grouping; map it to a region in `REGION_MAP` (in `mountain-bike-trails.ts`) |
| `rating` | `string` | `easy` \| `intermediate` \| `advanced` \| `expert` \| `''` — drives the color |
| `color` | `string` | Use the `trailColor(rating, isGreenway)` helper at the top of this data file |
| `icon` | `IconDefinition` | Font Awesome icon |
| `distance?` | `number` | Miles — **script-generated** |
| `elevationGain/Loss/Min/Max?` | `number` | Feet — **script-generated** |
| `defaultBounds?` | `[swLng, swLat, neLng, neLat]` | **script-generated** |
| `bounds?` | `mapboxgl.LngLatBounds` | Runtime only |

`REGION_MAP` (in `mountain-bike-trails.ts`) maps each `recArea` to a geographic
region for the sidebar grouping — add an entry when you introduce a new
`recArea`.

## Attractions

Open **Map content → Attractions** in Payload to add or edit an attraction.
Choose its city, fill in its name, description, and address, set its latitude
and longitude, then choose an icon and publish. The public map and embeds read
the published attractions for their city.

Run `pnpm db:seed:attractions` after migrating to import the bundled cities and
the three Chattanooga school traffic gardens once. Make subsequent changes
in Payload. The map uses `src/data/attraction-seed.json` when Payload is
unavailable. An empty list from Payload means the city has no published
attractions. The school traffic garden pins use campus coordinates from the
[NCES school location dataset](https://catalog.data.gov/dataset/public-school-locations-2024-25).

## BikeResource (`bike-resources.ts`)

Point markers with a name, description, address, latitude, and longitude.

## LocalResource (`local-resources.ts`)

| Field | Type | Notes |
|---|---|---|
| `name`, `description`, `url` | `string` | Resource card; `url` may be a path (`/about`) or external |
| `icon` | `IconDefinition` | Font Awesome icon |
| `colorTheme` | `'blue' \| 'green' \| 'purple' \| 'gray'` | Card accent |
| `secondaryDescription?` / `secondaryUrl?` / `secondaryLinkText?` | `string` | Optional second link |

## Script-generated fields

The Python scripts in `scripts/` own these fields — hand-authoring them is
pointless, they get overwritten. See [DEPLOYING.md](DEPLOYING.md) for setup.

| Script | Writes |
|---|---|
| `import-chattanooga-routes.ts` | Normalizes the verified Riverwalk shapefile and upserts it into Payload without writing generated GIS data to Git |
| `prepare_chattanooga_routes.py` | Streams normalized route GeoJSON to the importer, or writes an explicitly requested temporary output |
| `fix_route_directions.py` | Detects and repairs inconsistent multipart loop direction |
| `add_trail_elevation.py` | `MountainBikeTrail` elevation stats (`elevationGain/Loss/Min/Max`, `distance`) + per-trail `public/data/elevation/chattanooga/{slug}.json` |
| `add_trail_bounds.py` | `MountainBikeTrail.defaultBounds` and `distance` |
| `validate_trails.py` | Read-only — flags geometry/elevation anomalies |
| `mtb_project_trail_validation.py` | Read-only — compares local curated MTB trails with minimal MTB Project route metadata; see [MTB_PROJECT_VALIDATION.md](MTB_PROJECT_VALIDATION.md) |

### Per-trail elevation JSON (`public/data/elevation/<city>/{slug}.json`)

Written by `add_trail_elevation.py`, consumed by the elevation chart:

```ts
interface ElevationProfile {
  trail: string;
  distance: number;        // total distance, feet
  gain: number;            // feet
  loss: number;            // feet
  min: number;             // feet
  max: number;             // feet
  profile: [number, number, number, number][]; // [distance_ft, elevation_ft, lng, lat]
}
```
