// Every endpoint the web app reaches its map vendor through. Each city's
// MapConfig carries one of these, so moving a city to another tile host (or to
// MapLibre and self-hosted tiles) starts by giving it a different value here
// rather than by hunting vendor URLs through the code.
//
// Templates use `{name}` placeholders, filled by `fillUrlTemplate`. Tile
// templates are plain https `{z}/{x}/{y}` URLs; `{accessToken}` is filled only
// where a template asks for it, so a self-hosted source simply leaves it out.

/** How a DEM tile packs elevation into RGB; see `decodeElevationMeters`. */
export type DemEncoding = 'mapbox' | 'terrarium';

export interface DemSource {
  /** https tile template with `{z}`, `{x}`, `{y}` and optionally `{accessToken}`. */
  tiles: string;
  encoding: DemEncoding;
  /** Pixel width of one tile. */
  tileSize: number;
  /** Deepest zoom the source serves. */
  maxzoom: number;
}

export interface MapProviderConfig {
  /** The style handed to the map library. Today a `mapbox://styles/…` URL. */
  styleUrl: string;
  /**
   * Base of the HTTP API that serves a `mapbox://styles/<owner>/<id>` style as
   * JSON, so the app can prune it before the map loads it.
   */
  styleApiUrl: string;
  /** Public token for the endpoints below; empty when unset. */
  accessToken: string;
  /**
   * Terrain the OSM elevation pane samples in the browser. The pane's headline
   * numbers come from `public/data/osm-elevation/`, which
   * `scripts/osm_trail_elevation.py` builds from `trailMeasurementDem`, so a
   * city given another DEM needs those files regenerated from it too, or its
   * chart and headline describe different terrain.
   */
  dem: DemSource;
  /**
   * Forward geocoder, with `{query}` and `{accessToken}` placeholders. The
   * response must be GeoJSON features carrying a `center` (Mapbox Geocoding v5).
   */
  geocoderUrl: string;
  /** Content-Security-Policy sources the map library and these endpoints use. */
  contentSecurity: {
    imgSrc: string[];
    connectSrc: string[];
  };
}

export type EditorBasemap = 'satellite' | 'streets';

/**
 * Mapbox Terrain-RGB v1, sampled as raw PNGs (`.pngraw`, which skips the
 * lossy re-encode `.png` allows).
 */
const mapboxTerrainRgb: DemSource = {
  tiles:
    'https://api.mapbox.com/v4/mapbox.terrain-rgb/{z}/{x}/{y}.pngraw?access_token={accessToken}',
  encoding: 'mapbox',
  tileSize: 256,
  maxzoom: 15,
};

/**
 * The DEM every stored trail measurement was taken against: the server-side
 * trail measurer, `scripts/osm_trail_elevation.py`, and the checked-in
 * elevation profiles all read it. It is not per city because the admin's
 * preview endpoint measures lines before they belong to one, and because
 * changing it changes every re-measured trail's numbers. Move it only together
 * with a deliberate re-measure of every trail.
 */
export const trailMeasurementDem: DemSource = mapboxTerrainRgb;

/**
 * Basemap styles offered by the admin geometry editors. Global, not per city:
 * the admin is not city-scoped, so a per-city value would follow whichever
 * hostname the curator signed in on rather than the trail being edited.
 */
export const editorBasemaps: Record<EditorBasemap, string> = {
  satellite: 'mapbox://styles/mapbox/satellite-streets-v12',
  streets: 'mapbox://styles/mapbox/outdoors-v12',
};

// The upstream Open Bike Map style. Its `composite` source merges Mapbox's own
// tilesets with private `swuller.*` ones, so **only a token on that account can
// render it** — every other token gets a 404 for the whole composite, which
// silently blanks the entire basemap while runtime-attached sources (GeoJSON
// overlays, the OSM trails tileset) keep drawing. The symptom is a map showing
// trails floating on nothing.
//
// A fork therefore needs its own style: set NEXT_PUBLIC_MAPBOX_STYLE_URL.
const DEFAULT_STYLE_URL =
  'mapbox://styles/swuller/cm91zy289001p01qu4cdsdcgt?optimize=true';

/**
 * Today's provider for every city. A function rather than a constant so the
 * env vars are read when `map.config.ts` builds its city table, which is what
 * the config tests reset modules to observe.
 */
export function mapboxProvider(): MapProviderConfig {
  return {
    styleUrl: process.env.NEXT_PUBLIC_MAPBOX_STYLE_URL || DEFAULT_STYLE_URL,
    styleApiUrl: 'https://api.mapbox.com/styles/v1',
    // Public (pk.*) Mapbox token — set NEXT_PUBLIC_MAPBOX_TOKEN in .env.local
    // and in your host's environment for production. See .env.example.
    accessToken: process.env.NEXT_PUBLIC_MAPBOX_TOKEN ?? '',
    dem: mapboxTerrainRgb,
    geocoderUrl:
      'https://api.mapbox.com/geocoding/v5/mapbox.places/{query}.json?access_token={accessToken}&limit=1',
    contentSecurity: {
      imgSrc: ['https://api.mapbox.com'],
      // events.* is Mapbox GL's telemetry; *.tiles.* serves style tilesets.
      connectSrc: [
        'https://api.mapbox.com',
        'https://events.mapbox.com',
        'https://*.tiles.mapbox.com',
      ],
    },
  };
}

/**
 * Fills `{name}` placeholders, URI-encoding each value. A placeholder with no
 * value is left in place, so a missing one shows up in the request rather than
 * silently becoming an empty path segment.
 */
export function fillUrlTemplate(
  template: string,
  values: Record<string, string | number>,
): string {
  return template.replace(/\{(\w+)\}/g, (placeholder, name: string) =>
    Object.hasOwn(values, name)
      ? encodeURIComponent(String(values[name]))
      : placeholder,
  );
}
