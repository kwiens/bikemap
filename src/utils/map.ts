import type * as GeoJSON from 'geojson';
import mapboxgl from 'mapbox-gl';
import type { BikeRoute, MountainBikeTrail } from '@/data/geo_data';
import { mountainBikeConfig } from '@/data/geo_data';
import { fillUrlTemplate, type MapProviderConfig } from '@/config/map-provider';
import { mapConfig } from '@/config/map.config';
import { noteContentResponse } from '@/utils/offline-copies';
import { fetchRouteCollection } from '@/utils/route-source';
import { regionOf } from '@/data/trail-region';
import {
  getMountainBikeTrails,
  onMountainBikeTrailsChange,
} from '@/data/trail-source';
import { RATING_COLORS, UNRATED_COLOR } from '@/data/trail-metadata';
import {
  STYLE_OWNED_ROUTE_LAYER_IDS,
  STYLE_OWNED_ROUTE_TILESET_IDS,
  STYLE_STRAY_LAYER_IDS,
  STYLE_STRAY_TILESET_IDS,
} from '@/data/mapbox-style';
import {
  OSM_BIKE_TRAIL_FILTER,
  OSM_TRAILS_SOURCE_ID,
  OSM_TRAILS_LAYER_ID,
  OSM_TRAILS_CASING_LAYER_ID,
  OSM_TRAILS_HIT_LAYER_ID,
  OSM_POI_LAYER_ID,
  OSM_TRAILS_SOURCE_LAYER,
  OSM_POI_SOURCE_LAYER,
  OSM_TRAILS_TILEJSON_URL,
  MTB_SCALE_RATING,
  osmTrailDetails,
} from '@/data/osm-trails';
import {
  lookupPrecomputedElevation,
  buildOsmElevationProfile,
} from '@/utils/osm-elevation';
import {
  BIKE_NETWORK_BASE_CLASSES,
  BIKE_NETWORK_BASE_LAYER_ID,
  BIKE_NETWORK_CLASSES,
  BIKE_NETWORK_INFRA_CLASSES,
  BIKE_NETWORK_INFRA_LAYER_ID,
  BIKE_NETWORK_SOURCE_ID,
} from '@/data/bike-network';
import { parseGeographicBounds } from '@/utils/geographic-bounds';
import { getSheetInset } from '@/utils/sheet-inset';

// --- Shared layer plumbing ----------------------------------------------------

// Rounded line-cap/join layout fragment shared by every line layer we add.
const ROUND_LINE = {
  'line-cap': 'round' as const,
  'line-join': 'round' as const,
};

// Curated MTB trail layers additionally tighten the round-join limit.
const ROUND_LINE_LIMIT = {
  ...ROUND_LINE,
  'line-round-limit': 0.1,
};

// Add a source only if the map doesn't already have it.
function ensureSource(
  map: mapboxgl.Map,
  id: string,
  spec: mapboxgl.SourceSpecification,
): void {
  if (!map.getSource(id)) {
    map.addSource(id, spec);
  }
}

// Add a layer only if the map doesn't already have it.
function addLayerOnce(
  map: mapboxgl.Map,
  spec: mapboxgl.LayerSpecification,
  beforeId?: string,
): void {
  if (!map.getLayer(spec.id)) {
    map.addLayer(spec, beforeId);
  }
}

// Flip visibility on each of the given layers that exists on the map.
function setLayersVisibility(
  map: mapboxgl.Map,
  ids: string[],
  visible: boolean,
): void {
  const value = visible ? 'visible' : 'none';
  for (const id of ids) {
    if (map.getLayer(id)) {
      map.setLayoutProperty(id, 'visibility', value);
    }
  }
}

// Show a pointer cursor while hovering over a layer's features.
export function registerPointerCursor(
  map: mapboxgl.Map,
  layerId: string,
): void {
  map.on('mouseenter', layerId, () => {
    map.getCanvas().style.cursor = 'pointer';
  });
  map.on('mouseleave', layerId, () => {
    map.getCanvas().style.cursor = '';
  });
}

// Flatten a feature's line geometry: a LineString yields one line, a
// MultiLineString yields each of its lines, anything else yields none.
function linesOfFeature(feature: GeoJSON.Feature): GeoJSON.Position[][] {
  const geom = feature.geometry;
  if (geom.type === 'LineString') return [geom.coordinates];
  if (geom.type === 'MultiLineString') return geom.coordinates;
  return [];
}

export const BIKE_ROUTE_SOURCE_ID = 'bike-routes-source';
export const BIKE_ROUTE_LAYER_ID = 'bike-routes';
export const BIKE_ROUTE_CASING_LAYER_ID = 'bike-routes-casing';
export const LINE_HIT_TOLERANCE_PX = 12;

function routePropertyExpression(
  routes: readonly BikeRoute[],
  property: 'color' | 'defaultWidth',
): mapboxgl.Expression {
  const expression: unknown[] = ['match', ['get', 'id']];
  for (const route of routes) {
    expression.push(route.id, route[property]);
  }
  expression.push(property === 'color' ? '#2563EB' : 8);
  return expression as mapboxgl.Expression;
}

function removeStyleData(
  style: mapboxgl.StyleSpecification,
  layerIds: readonly string[],
  tilesetIds: readonly string[],
): mapboxgl.StyleSpecification {
  const removedLayerIds = new Set(layerIds);
  const removedTilesetIds = new Set(tilesetIds);
  const composite = style.sources.composite;
  let nextComposite = composite;

  if (
    composite &&
    'url' in composite &&
    typeof composite.url === 'string' &&
    composite.url.startsWith('mapbox://')
  ) {
    const queryIndex = composite.url.indexOf('?');
    const sourceList = composite.url.slice(
      'mapbox://'.length,
      queryIndex === -1 ? undefined : queryIndex,
    );
    const query = queryIndex === -1 ? '' : composite.url.slice(queryIndex);
    const keptSources = sourceList
      .split(',')
      .filter((sourceId) => !removedTilesetIds.has(sourceId));

    nextComposite = {
      ...composite,
      url: `mapbox://${keptSources.join(',')}${query}`,
    };
  }

  return {
    ...style,
    sources: {
      ...style.sources,
      ...(nextComposite ? { composite: nextComposite } : {}),
    },
    layers: style.layers.filter((layer) => !removedLayerIds.has(layer.id)),
  };
}

/** Remove Studio-owned route layers and their dedicated vector tilesets. */
export function removeStyleOwnedBikeRoutes(
  style: mapboxgl.StyleSpecification,
): mapboxgl.StyleSpecification {
  return removeStyleData(
    style,
    STYLE_OWNED_ROUTE_LAYER_IDS,
    STYLE_OWNED_ROUTE_TILESET_IDS,
  );
}

/** Remove orphan trail layers and their dedicated vector tilesets. */
export function removeStrayTrailDataFromStyle(
  style: mapboxgl.StyleSpecification,
): mapboxgl.StyleSpecification {
  return removeStyleData(style, STYLE_STRAY_LAYER_IDS, STYLE_STRAY_TILESET_IDS);
}

/** An import of Mapbox Standard (or a Standard variant) as a basemap. */
function isStandardBasemapImport(
  styleImport: NonNullable<mapboxgl.StyleSpecification['imports']>[number],
): boolean {
  const url = typeof styleImport.url === 'string' ? styleImport.url : '';
  return /^mapbox:\/\/styles\/mapbox\/standard(?:[-/?]|$)/.test(url);
}

/**
 * Drop an imported Mapbox Standard basemap from a style that paints its own.
 *
 * The Studio style is a classic style (its own background, roads, labels)
 * that also imports all of Standard underneath. The classic layers cover
 * Standard almost completely, but Mapbox still evaluates and draws Standard's
 * ~190 layers, 3D trees, buildings and landmarks every frame: 341 layers in
 * the render order instead of ~150. Measured in the app's WebView on an
 * Android emulator at 4x CPU throttling, removing it took panning from 17.7
 * to 31.2 fps and pinch-zoom from 15.5 to 30.5 fps (median of 6 interleaved
 * runs each). What it costs on screen: Standard's faint 3D building outlines
 * at street zoom, which the classic style's own (hidden) building layer does
 * not replace.
 *
 * Only Standard basemap imports go: any other import (a data or overlay
 * fragment) is something the style means to draw. A style with no
 * background layer of its own relies on Standard for its basemap, so it is
 * returned unchanged. When the style fetch fails, the configured URL loads
 * as is and still pays for Standard.
 */
export function removeOverdrawnBasemapImports(
  style: mapboxgl.StyleSpecification,
): mapboxgl.StyleSpecification {
  const paintsOwnBasemap = style.layers.some(
    (layer) => layer.type === 'background',
  );
  if (!paintsOwnBasemap || !style.imports?.length) return style;
  const kept = style.imports.filter(
    (styleImport) => !isStandardBasemapImport(styleImport),
  );
  if (kept.length === style.imports.length) return style;
  if (kept.length > 0) return { ...style, imports: kept };
  const { imports: _overdrawn, ...withoutImports } = style;
  return withoutImports;
}

/** Fetch the optimized Studio style once and prune data unused by this city. */
export async function loadOptimizedMapStyle(
  provider: Pick<MapProviderConfig, 'accessToken' | 'styleApiUrl' | 'styleUrl'>,
  pruneStudioRoutes: boolean,
  signal?: AbortSignal,
): Promise<mapboxgl.StyleSpecification | string> {
  const { accessToken, styleApiUrl, styleUrl } = provider;
  const match = /^mapbox:\/\/styles\/([^/]+)\/([^?]+)/.exec(styleUrl);
  if (!match) return styleUrl;

  const [, owner, styleId] = match;
  const apiUrl = new URL(
    `${styleApiUrl}/${owner}/${styleId}${new URL(styleUrl).search}`,
  );
  apiUrl.searchParams.set('optimize', 'true');
  apiUrl.searchParams.set('access_token', accessToken);

  let response: Response;
  try {
    response = await fetch(apiUrl, { signal });
  } catch (error) {
    if (signal?.aborted) throw error;
    // No answer at all. Offline, the configured style would fail the same
    // way and leave no map at all, so draw our own trails and routes on a
    // blank one instead. Online it was most likely a blip (a network switch,
    // a DNS hiccup), so let Mapbox load the configured style, as when
    // pruning fails, rather than show grey until Map.tsx's next recovery
    // attempt swaps the basemap back in (utils/basemap-recovery).
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      console.warn('Mapbox style unreachable; using the offline style.', error);
      return offlineMapStyle();
    }
    console.warn(
      'Mapbox style request failed; using the configured style.',
      error,
    );
    return styleUrl;
  }

  try {
    if (!response.ok) {
      throw new Error(`Mapbox style request failed (${response.status})`);
    }
    let style = (await response.json()) as mapboxgl.StyleSpecification;
    style = removeStrayTrailDataFromStyle(style);
    style = removeOverdrawnBasemapImports(style);
    if (pruneStudioRoutes) style = removeStyleOwnedBikeRoutes(style);
    return style;
  } catch (error) {
    // Teardown deliberately aborts this request. Do not turn that into a
    // fallback style load (or a warning) in the effect that is going away.
    if (signal?.aborted) throw error;

    console.warn(
      'Could not prune unused Studio data; using the configured style.',
      error,
    );
    return styleUrl;
  }
}

/** Behind the map when the basemap cannot load; the app's loading grey. */
const OFFLINE_BACKGROUND_COLOR = '#f3f4f6';
/** The offline style's only layer, which no Mapbox style shares. */
const OFFLINE_BACKGROUND_LAYER_ID = 'offline-background';

/**
 * The style the map falls back to with no connection: no basemap, only a
 * background, so the city's own layers (added after load) still draw.
 *
 * Mapbox's terms forbid caching its styles and tiles outside its SDKs, so
 * the service worker never stores them and offline this is the basemap.
 * `glyphs` lets label layers be added; their text appears only for fonts
 * the browser still has cached. No sprite: a sprite that fails to load is a
 * style error, and icon layers simply draw nothing without one.
 */
export function offlineMapStyle(): mapboxgl.StyleSpecification {
  return {
    version: 8,
    glyphs: 'mapbox://fonts/mapbox/{fontstack}/{range}.pbf',
    sources: {},
    layers: [
      {
        id: OFFLINE_BACKGROUND_LAYER_ID,
        type: 'background',
        paint: { 'background-color': OFFLINE_BACKGROUND_COLOR },
      },
    ],
  };
}

/** Whether `style` is `offlineMapStyle()` rather than a Mapbox style. */
export function isOfflineMapStyle(
  style: mapboxgl.StyleSpecification | string,
): boolean {
  return (
    typeof style !== 'string' &&
    style.layers.some((layer) => layer.id === OFFLINE_BACKGROUND_LAYER_ID)
  );
}

/** Whether the map is drawing on the offline style instead of its basemap. */
export function isShowingOfflineStyle(map: mapboxgl.Map): boolean {
  return Boolean(map.getLayer(OFFLINE_BACKGROUND_LAYER_ID));
}

/** How long a restored style may take to load before it counts as failed. */
const RESTORE_STYLE_TIMEOUT_MS = 20_000;

/**
 * Replaces the map's style with `style`, resolving `true` once it has
 * loaded. A style that errors first (its imports or sprite fail) or takes
 * longer than `timeoutMs` is swapped for the offline style again, resolving
 * `false` once that has loaded: it has nothing to fetch, so it always does.
 *
 * Either way every source and layer the app added is gone afterwards: add
 * them again when this settles. `diff: false` rebuilds the style, so
 * `style.load` always fires; a diff would also delete the app's layers,
 * just less predictably.
 */
export function restoreMapStyle(
  map: mapboxgl.Map,
  style: mapboxgl.StyleSpecification,
  timeoutMs = RESTORE_STYLE_TIMEOUT_MS,
): Promise<boolean> {
  // The typings mark the font options as required; Mapbox defaults them.
  const rebuild = { diff: false } as Parameters<mapboxgl.Map['setStyle']>[1];
  return new Promise((resolve) => {
    const settle = () => {
      clearTimeout(timeout);
      map.off('error', handleError);
      map.off('style.load', handleStyleLoad);
    };
    const handleStyleLoad = () => {
      settle();
      resolve(true);
    };
    const fallBack = (reason: unknown) => {
      settle();
      console.warn(
        'Mapbox style failed to load; using the offline style.',
        reason,
      );
      map.once('style.load', () => resolve(false));
      map.setStyle(offlineMapStyle(), rebuild);
    };
    const handleError = (event: { error?: Error; tile?: unknown }) => {
      if (!event.tile) fallBack(event.error);
    };
    const timeout = setTimeout(
      () => fallBack(new Error(`No style.load within ${timeoutMs} ms`)),
      timeoutMs,
    );
    map.on('error', handleError);
    map.once('style.load', handleStyleLoad);
    map.setStyle(style, rebuild);
  });
}

/**
 * Resolves on the map's first `load`, rejects if its style cannot load.
 *
 * A tile that fails is not fatal: offline most of them do, and the map is
 * still worth showing. A style that fails while the device is offline (a
 * style the HTTP cache had, whose imports it did not) is replaced once by
 * the offline style rather than leaving no map at all.
 */
export function waitForMapLoad(
  map: mapboxgl.Map,
  isOffline: () => boolean = () => navigator.onLine === false,
): Promise<void> {
  return new Promise((resolve, reject) => {
    let isUsingOfflineStyle = false;
    const handleError = (event: { error?: Error; tile?: unknown }) => {
      if (event.tile) return;
      if (!isUsingOfflineStyle && isOffline()) {
        isUsingOfflineStyle = true;
        map.setStyle(offlineMapStyle());
        return;
      }
      map.off('error', handleError);
      reject(event.error ?? new Error('Mapbox style failed to load'));
    };
    map.on('error', handleError);
    map.once('load', () => {
      map.off('error', handleError);
      resolve();
    });
  });
}

// Route utilities
/** The Studio style interleaves road geometry with symbols such as tunnel arrows. */
export function routeLabelLayerId(
  layers: readonly mapboxgl.LayerSpecification[],
): string | undefined {
  const lastRoadIndex = layers.findLastIndex(
    (layer) =>
      layer.type !== 'symbol' &&
      'source-layer' in layer &&
      layer['source-layer'] === 'road',
  );
  return layers.find(
    (layer, index) => index > lastRoadIndex && layer.type === 'symbol',
  )?.id;
}

export function updateRouteOpacity(
  map: mapboxgl.Map,
  routes: BikeRoute[],
  selectedId: string | null,
  opacity: { selected: number; unselected: number },
) {
  const hasCombinedLayer = Boolean(map.getLayer(BIKE_ROUTE_LAYER_ID));

  if (hasCombinedLayer) {
    const width = routePropertyExpression(routes, 'defaultWidth');
    const isSelected: mapboxgl.Expression = [
      '==',
      ['get', 'id'],
      selectedId ?? '',
    ];
    const routeOpacity: number | mapboxgl.Expression = selectedId
      ? ['case', isSelected, opacity.selected, opacity.unselected]
      : opacity.unselected;

    map.setPaintProperty(BIKE_ROUTE_LAYER_ID, 'line-opacity', routeOpacity);

    if (map.getLayer(BIKE_ROUTE_CASING_LAYER_ID)) {
      const casingOpacity: number | mapboxgl.Expression = selectedId
        ? ['case', isSelected, opacity.selected * 0.8, opacity.unselected * 0.8]
        : opacity.unselected * 0.8;
      const casingWidth: mapboxgl.Expression = selectedId
        ? ['case', isSelected, ['+', width, 4], ['+', width, 2]]
        : ['+', width, 2];

      map.setPaintProperty(
        BIKE_ROUTE_CASING_LAYER_ID,
        'line-opacity',
        casingOpacity,
      );
      map.setPaintProperty(
        BIKE_ROUTE_CASING_LAYER_ID,
        'line-width',
        casingWidth,
      );
    }
  }

  routes.forEach((route) => {
    const isSelected = route.id === selectedId;
    if (map.getLayer(route.id)) {
      try {
        map.setPaintProperty(
          route.id,
          'line-opacity',
          isSelected ? opacity.selected : opacity.unselected,
        );

        // Update casing layer
        const casingId = `${route.id}-casing`;
        if (map.getLayer(casingId)) {
          map.setPaintProperty(
            casingId,
            'line-opacity',
            isSelected ? opacity.selected * 0.8 : opacity.unselected * 0.8,
          );
          map.setPaintProperty(
            casingId,
            'line-width',
            isSelected ? route.defaultWidth + 4 : route.defaultWidth + 2,
          );
        }
      } catch (error) {
        console.error(`Error setting opacity for route ${route.id}:`, error);
      }
    }
  });
}

const BOUNDS_PADDING_PX = 60;

export function flyToBounds(
  map: mapboxgl.Map,
  bounds: mapboxgl.LngLatBounds,
  { durationMs = 1000 }: { durationMs?: number } = {},
): void {
  map.fitBounds(bounds, {
    ...boundsPadding(map),
    duration: durationMs,
    essential: true,
  });
}

/**
 * Padding for fitting bounds into the part of the map a phone bottom sheet
 * leaves visible. Without a sheet it is the uniform padding the map always
 * used. With one, the padding is passed per call and not retained
 * (`retainPadding: false`): the sheet moves on its own, and a retained
 * bottom padding would go stale and push every later camera move off-centre.
 */
export function boundsPadding(
  map: mapboxgl.Map,
): Pick<mapboxgl.EasingOptions, 'padding' | 'retainPadding'> {
  const insetPx = getSheetInset();
  if (insetPx <= 0) return { padding: BOUNDS_PADDING_PX };
  // Leave the bounds at least a sliver of height on a very short map.
  const maxBottom = Math.max(
    BOUNDS_PADDING_PX,
    map.getContainer().clientHeight - BOUNDS_PADDING_PX * 2 - 40,
  );
  return {
    padding: {
      top: BOUNDS_PADDING_PX,
      left: BOUNDS_PADDING_PX,
      right: BOUNDS_PADDING_PX,
      bottom: Math.min(maxBottom, BOUNDS_PADDING_PX + insetPx),
    },
    retainPadding: false,
  };
}

export function calculateRouteBounds(
  map: mapboxgl.Map,
  _route: BikeRoute,
  layer: mapboxgl.AnyLayer,
): mapboxgl.LngLatBounds | null {
  const sourceId = layer.source;
  const sourceLayer = layer['source-layer'];

  if (!sourceId) {
    return null;
  }

  const filter = 'filter' in layer ? layer.filter : undefined;
  const features = map.querySourceFeatures(sourceId, {
    ...(sourceLayer ? { sourceLayer } : {}),
    ...(filter ? { filter } : {}),
  });

  if (features.length === 0) {
    return null;
  }

  // Calculate bounds of all features
  const bounds = new mapboxgl.LngLatBounds();

  features.forEach((feature: GeoJSON.Feature) => {
    for (const line of linesOfFeature(feature)) {
      for (const coord of line) {
        bounds.extend(coord as [number, number]);
      }
    }
  });

  // Only return bounds if we have valid coordinates
  return bounds.isEmpty() ? null : bounds;
}

// Coordinate utilities
export function findLocationInArray<
  T extends { latitude: number; longitude: number },
>(items: T[], coordinates: [number, number]): T | undefined {
  return items.find(
    (item) =>
      item.longitude === coordinates[0] && item.latitude === coordinates[1],
  );
}

/** Query visible line layers inside a touch-friendly screen-space box. */
export function queryNearbyLineFeatures(
  map: mapboxgl.Map,
  point: { x: number; y: number },
  layerIds: string[],
  tolerance = LINE_HIT_TOLERANCE_PX,
): mapboxgl.MapboxGeoJSONFeature[] {
  const activeLayers = layerIds.filter((id) => map.getLayer(id));
  if (activeLayers.length === 0) return [];

  const bounds: [[number, number], [number, number]] = [
    [point.x - tolerance, point.y - tolerance],
    [point.x + tolerance, point.y + tolerance],
  ];
  return map.queryRenderedFeatures(bounds, { layers: activeLayers });
}

// Mountain bike trail utilities
export function calculateTrailBounds(
  map: mapboxgl.Map,
  trailName: string,
): mapboxgl.LngLatBounds | null {
  for (const cfg of TRAIL_LAYERS) {
    const source = sourceIdForLayer(map, cfg);
    if (!source) continue;

    const features = map.querySourceFeatures(source, {
      ...(cfg.sourceLayer ? { sourceLayer: cfg.sourceLayer } : {}),
      filter: trailMatchExpr(cfg, trailName),
    });

    if (features.length === 0) continue;

    const bounds = new mapboxgl.LngLatBounds();
    for (const feature of features) {
      for (const line of linesOfFeature(feature)) {
        for (const coord of line) {
          bounds.extend(coord as [number, number]);
        }
      }
    }

    // Only return bounds if we have valid coordinates (calling getNorth() on
    // an empty LngLatBounds throws).
    if (!bounds.isEmpty()) {
      return bounds;
    }
  }

  return null;
}

/** Convert a [swLng, swLat, neLng, neLat] tuple to LngLatBounds, or return undefined. */
export function toLngLatBounds(
  defaultBounds: [number, number, number, number] | undefined,
): mapboxgl.LngLatBounds | undefined {
  const bounds = parseGeographicBounds(defaultBounds);
  if (!bounds) return undefined;
  const [swLng, swLat, neLng, neLat] = bounds;
  return new mapboxgl.LngLatBounds([swLng, swLat], [neLng, neLat]);
}

// Anything carrying runtime bounds plus a static [swLng, swLat, neLng, neLat]
// fallback (both BikeRoute and MountainBikeTrail qualify).
interface BoundedItem {
  bounds?: mapboxgl.LngLatBounds;
  defaultBounds?: [number, number, number, number];
}

function initBoundsFromDefaults(items: BoundedItem[]): void {
  for (const item of items) {
    if (!item.bounds && item.defaultBounds) {
      item.bounds = toLngLatBounds(item.defaultBounds);
    }
  }
}

export function initTrailBoundsFromDefaults(trails: MountainBikeTrail[]): void {
  initBoundsFromDefaults(trails);
}

export function initRouteBoundsFromDefaults(routes: BikeRoute[]): void {
  initBoundsFromDefaults(routes);
}

export function getAreaBounds(
  trails: MountainBikeTrail[],
  areaName: string,
): mapboxgl.LngLatBounds | null {
  const bounds = new mapboxgl.LngLatBounds();
  let hasCoords = false;
  for (const trail of trails) {
    if (trail.recArea !== areaName && regionOf(trail) !== areaName) continue;
    const trailBounds = trail.bounds ?? toLngLatBounds(trail.defaultBounds);
    if (trailBounds) {
      bounds.extend(trailBounds);
      hasCoords = true;
    }
  }
  return hasCoords ? bounds : null;
}

// Trail layer configuration — each entry represents a Mapbox layer
// containing mountain bike trails with its own property names
interface TrailLayerConfig {
  layerId: string;
  sourceLayer?: string;
  trailProp: string; // feature property containing the trail name
  sourceId?: string;
  tilesetUrl?: string;
  geojsonUrl?: string;
  geojsonFallbackUrl?: string;
  matchBy?: 'name' | 'osmId';
  // Maps the raw feature-property value (e.g. tileset 'Trail' name) to the
  // line color. Falls back to UNRATED_COLOR for anything unlisted.
  colorMap: Record<string, string>;
}

// These two lookups are derived from the trail list, which now arrives from the
// database at render time rather than being fixed at import time. Building them
// lazily (and dropping them when the list changes) keeps the derivation in one
// place instead of forcing every caller to thread trails through.
let trailByNameCache: Map<string, MountainBikeTrail> | null = null;
let osmIdOwnerCache: Map<string, MountainBikeTrail> | null = null;

onMountainBikeTrailsChange(() => {
  trailByNameCache = null;
  osmIdOwnerCache = null;
});

// Look up a curated trail by its trailName (used to resolve osmIds for layers
// that match by OSM_ID rather than by name).
function trailByName(): Map<string, MountainBikeTrail> {
  if (!trailByNameCache) {
    trailByNameCache = new Map(
      getMountainBikeTrails().map((t) => [t.trailName, t]),
    );
  }
  return trailByNameCache;
}

// A single OSM way can be shared by several curated trails (named trails that
// physically overlap on one way). Pick ONE deterministic owner per way id so
// that the rendered color and a click's resolved trail always agree — never a
// silent array-order tiebreak. Owner = most specific (fewest ways), then
// shortest, then name, so a short trail that *is* the way wins over a long
// trail merely passing through it.
function osmIdOwner(): Map<string, MountainBikeTrail> {
  if (osmIdOwnerCache) {
    return osmIdOwnerCache;
  }

  const owner = new Map<string, MountainBikeTrail>();
  const moreSpecific = (
    a: MountainBikeTrail,
    b: MountainBikeTrail,
  ): boolean => {
    const an = a.osmIds?.length ?? 0;
    const bn = b.osmIds?.length ?? 0;
    if (an !== bn) return an < bn;
    const ad = a.distance ?? Number.POSITIVE_INFINITY;
    const bd = b.distance ?? Number.POSITIVE_INFINITY;
    if (ad !== bd) return ad < bd;
    return a.trailName < b.trailName;
  };
  for (const trail of getMountainBikeTrails()) {
    for (const id of trail.osmIds ?? []) {
      const key = String(id);
      const cur = owner.get(key);
      if (!cur || moreSpecific(trail, cur)) owner.set(key, trail);
    }
  }

  osmIdOwnerCache = owner;
  return owner;
}

// The key expression a layer's color/match expressions read. OSM_ID is numeric
// in the tiles; coerce to string so literal id lists compare reliably.
function matchKeyExpr(cfg: TrailLayerConfig): mapboxgl.Expression {
  return cfg.matchBy === 'osmId'
    ? ['to-string', ['get', 'OSM_ID']]
    : ['get', cfg.trailProp];
}

// Boolean "does this feature belong to the selected trail?" expression.
function trailMatchExpr(
  cfg: TrailLayerConfig,
  trailName: string,
): mapboxgl.Expression {
  if (cfg.matchBy === 'osmId') {
    const ids = (trailByName().get(trailName)?.osmIds ?? []).map(String);
    return ['in', ['to-string', ['get', 'OSM_ID']], ['literal', ids]];
  }
  return ['==', ['get', cfg.trailProp], trailName];
}

// Reverse lookup for osmId-matched layers: which curated trail owns this way?
// Uses the same deterministic owner as the color expression so a clicked
// segment's name and its color can never disagree.
export function trailNameForOsmId(osmId: string | number): string | null {
  return osmIdOwner().get(String(osmId))?.trailName ?? null;
}

// Boolean "does this feature belong to any of these trails?" expression.
function areaMatchExpr(
  cfg: TrailLayerConfig,
  trails: MountainBikeTrail[],
): mapboxgl.Expression {
  if (cfg.matchBy === 'osmId') {
    const ids = trails.flatMap((t) => t.osmIds ?? []).map(String);
    return ['in', ['to-string', ['get', 'OSM_ID']], ['literal', ids]];
  }
  const names = trails.map((trail) => trail.trailName);
  return ['in', ['get', cfg.trailProp], ['literal', names]];
}

function buildColorExpression(
  key: mapboxgl.Expression,
  colorMap: Record<string, string>,
): mapboxgl.Expression {
  const entries: (string | mapboxgl.Expression)[] = ['match', key];
  for (const [name, color] of Object.entries(colorMap)) {
    entries.push(name);
    entries.push(color);
  }
  entries.push(UNRATED_COLOR);
  return entries as mapboxgl.Expression;
}

function buildTrailLayerConfig(): TrailLayerConfig[] {
  return mountainBikeConfig.layers.map((layer) => {
    let colorMap: Record<string, string>;
    if (layer.matchBy === 'osmId') {
      // Color keyed by OSM_ID, using the deterministic per-way owner so a
      // shared way is colored as the same trail a click would select.
      colorMap = {};
      for (const [id, trail] of osmIdOwner()) colorMap[id] = trail.color;
    } else {
      colorMap = Object.fromEntries(
        getMountainBikeTrails().map((trail) => [trail.trailName, trail.color]),
      );
    }

    return {
      ...layer,
      colorMap,
    };
  });
}

const TRAIL_LAYERS: TrailLayerConfig[] = buildTrailLayerConfig();

function casingId(layerId: string): string {
  return `${layerId} Casing`;
}
function glowId(layerId: string): string {
  return `${layerId} Glow`;
}
export { TRAIL_LAYERS };

function sourceIdForLayer(
  map: mapboxgl.Map,
  cfg: TrailLayerConfig,
): string | null {
  const layer = map.getLayer(cfg.layerId) as
    | (mapboxgl.LayerSpecification & { source?: string })
    | undefined;
  return layer?.source ?? cfg.sourceId ?? null;
}

// Trails in a GeoJSON source this module creates are highlighted with feature
// state: the paint expressions below are set once, and a selection only flips
// per-trail flags. Changing a data-driven paint expression (or a layer's
// visibility) instead makes Mapbox re-tile the whole source, which stalled
// the map for hundreds of milliseconds on a phone each time a trail was
// picked. Layers matched by OSM id, or drawn from a vector tileset, keep the
// expression path below.
function usesTrailFeatureState(
  cfg: TrailLayerConfig,
): cfg is TrailLayerConfig & { sourceId: string } {
  return Boolean(cfg.sourceId && cfg.geojsonUrl) && cfg.matchBy !== 'osmId';
}

function promoteTrailId(cfg: TrailLayerConfig): { promoteId?: string } {
  return usesTrailFeatureState(cfg) ? { promoteId: cfg.trailProp } : {};
}

interface TrailHighlightState {
  selected: boolean;
  inArea: boolean;
  outOfArea: boolean;
  [key: string]: boolean;
}

const IS_SELECTED: mapboxgl.Expression = [
  'boolean',
  ['feature-state', 'selected'],
  false,
];
const IS_IN_AREA: mapboxgl.Expression = [
  'boolean',
  ['feature-state', 'inArea'],
  false,
];
const IS_OUT_OF_AREA: mapboxgl.Expression = [
  'boolean',
  ['feature-state', 'outOfArea'],
  false,
];

// The same values the expression path sets per mode, as one expression each.
const TRAIL_STATE_PAINT: Record<
  'base' | 'casing' | 'glow',
  { 'line-opacity': mapboxgl.Expression; 'line-width': mapboxgl.Expression }
> = {
  base: {
    'line-opacity': [
      'case',
      IS_SELECTED,
      0.9,
      IS_IN_AREA,
      0.9,
      IS_OUT_OF_AREA,
      0.4,
      0.5,
    ],
    'line-width': ['case', IS_SELECTED, 4, 3],
  },
  casing: {
    'line-opacity': [
      'case',
      IS_SELECTED,
      0.9,
      IS_IN_AREA,
      0.6,
      IS_OUT_OF_AREA,
      0.4,
      0.5,
    ],
    'line-width': ['case', IS_SELECTED, 6, 5],
  },
  glow: {
    'line-opacity': ['case', IS_SELECTED, 0.7, 0],
    'line-width': ['case', IS_SELECTED, 24, 0],
  },
};

// Trail ids that currently carry state, per map and source, so a new
// selection clears only those instead of every feature in the source.
const trailStateIds = new WeakMap<mapboxgl.Map, Map<string, Set<string>>>();

function setTrailStates(
  map: mapboxgl.Map,
  sourceId: string,
  states: Map<string, TrailHighlightState>,
): void {
  let bySource = trailStateIds.get(map);
  if (!bySource) {
    bySource = new Map();
    trailStateIds.set(map, bySource);
  }
  for (const id of bySource.get(sourceId) ?? []) {
    if (!states.has(id)) map.removeFeatureState({ source: sourceId, id });
  }
  for (const [id, state] of states) {
    map.setFeatureState({ source: sourceId, id }, state);
  }
  bySource.set(sourceId, new Set(states.keys()));
}

function applyTrailStatePaint(map: mapboxgl.Map, cfg: TrailLayerConfig): void {
  const layers = {
    base: cfg.layerId,
    casing: casingId(cfg.layerId),
    glow: glowId(cfg.layerId),
  };
  for (const [part, layerId] of Object.entries(layers) as [
    keyof typeof layers,
    string,
  ][]) {
    if (!map.getLayer(layerId)) continue;
    const paint = TRAIL_STATE_PAINT[part];
    map.setPaintProperty(layerId, 'line-opacity', paint['line-opacity']);
    map.setPaintProperty(layerId, 'line-width', paint['line-width']);
  }
  if (map.getLayer(layers.glow)) {
    map.setLayoutProperty(layers.glow, 'visibility', 'visible');
  }
}

// Attach any city-managed curated trail vector/GeoJSON sources that are not
// already baked into the Mapbox Studio style. Idempotent: skips existing ones.
export function ensureMtnBikeSource(map: mapboxgl.Map): void {
  try {
    for (const cfg of TRAIL_LAYERS) {
      if (!cfg.sourceId || (!cfg.tilesetUrl && !cfg.geojsonUrl)) continue;

      if (!map.getSource(cfg.sourceId)) {
        const { geojsonFallbackUrl, geojsonUrl, sourceId } = cfg;
        if (geojsonUrl && geojsonFallbackUrl) {
          // Fetched here rather than handed to Mapbox, which has no answer to
          // the URL failing. The source must exist before the layer below reads
          // it, so it starts empty and is filled in when the fetch settles —
          // deliberately not awaited, as the layers have to be added in this
          // same synchronous style-load pass.
          map.addSource(sourceId, {
            type: 'geojson',
            data: { type: 'FeatureCollection', features: [] },
            ...promoteTrailId(cfg),
          });
          void loadCuratedGeojson(
            map,
            sourceId,
            geojsonUrl,
            geojsonFallbackUrl,
          );
        } else {
          map.addSource(
            sourceId,
            geojsonUrl
              ? { type: 'geojson', data: geojsonUrl, ...promoteTrailId(cfg) }
              : { type: 'vector', url: cfg.tilesetUrl as string },
          );
        }
      }
      addLayerOnce(map, {
        id: cfg.layerId,
        type: 'line',
        source: cfg.sourceId,
        ...(cfg.sourceLayer ? { 'source-layer': cfg.sourceLayer } : {}),
        layout: ROUND_LINE_LIMIT,
        paint: {
          'line-color': UNRATED_COLOR,
          'line-width': 3,
          'line-opacity': 0.5,
        },
      });
    }
  } catch (error) {
    console.error('Failed to attach MTB trail source/layer:', error);
  }
}

/**
 * Fills a curated trail source from its API, falling back to the static file
 * the database was seeded from.
 *
 * The API is database-backed: with no `DATABASE_URL` or a database that is down
 * it answers 503, and one that has never been seeded answers with an empty
 * FeatureCollection. Both draw zero lines while the sidebar still lists every
 * trail from the checked-in data, so clicking one zooms to blank basemap. An
 * empty answer is therefore treated as a miss here — for a city configured with
 * a fallback, "no trails" is not a state the map is meant to be able to reach.
 */
export async function loadCuratedGeojson(
  map: mapboxgl.Map,
  sourceId: string,
  url: string,
  fallbackUrl: string,
): Promise<void> {
  // The API is allowed to be unavailable: this source explicitly carries a
  // static fallback. Logging that expected 503 as an error makes Next's dev
  // overlay report a failure even when the fallback loads successfully.
  const primary = await fetchFeatureCollection(url, false);
  const data = primary?.features.length
    ? primary
    : ((await fetchFeatureCollection(fallbackUrl)) ?? primary);

  if (!data) {
    console.error(
      `No curated trail GeoJSON from ${url} or its fallback ${fallbackUrl}.`,
    );
    return;
  }

  const source = map.getSource(sourceId) as mapboxgl.GeoJSONSource | undefined;
  // The style can be swapped out from under an in-flight fetch, which takes the
  // source with it.
  if (source?.setData) {
    source.setData(data);
  }
}

async function fetchFeatureCollection(
  url: string,
  shouldLogFailure = true,
): Promise<GeoJSON.FeatureCollection | null> {
  try {
    const response = await fetch(url);
    noteContentResponse(url, response);
    if (!response.ok) {
      if (shouldLogFailure) {
        console.error(`Trail GeoJSON at ${url} returned ${response.status}.`);
      }
      return null;
    }
    const data = (await response.json()) as GeoJSON.FeatureCollection;
    return Array.isArray(data?.features) ? data : null;
  } catch (error) {
    if (shouldLogFailure) {
      console.error(`Failed to load trail GeoJSON from ${url}:`, error);
    }
    return null;
  }
}

// --- Nationwide OSM bike trails (OpenStreetMap US tile service) ---------------

// Trail POIs we surface: trailhead parking (amenity=parking) and information
// points (tourism=information). Everything else in trail_poi is hidden.
export const OSM_POI_FILTER: mapboxgl.FilterSpecification = [
  'any',
  ['==', ['get', 'amenity'], 'parking'],
  ['==', ['get', 'tourism'], 'information'],
];

// Lines render only from this zoom in — nationwide trail geometry at lower
// zooms is dense and janky; the POI symbols gate higher still (z12).
const OSM_TRAILS_MIN_ZOOM = 9;

// Pick a Maki sprite icon per POI category (icons ship with the Mapbox style).
const OSM_POI_ICON_EXPRESSION: mapboxgl.Expression = [
  'case',
  ['==', ['get', 'amenity'], 'parking'],
  'parking',
  'information',
];

// Color by MTB difficulty, derived from the shared MTB_SCALE_RATING map so the
// line color and the popup difficulty badge can never disagree (incl. the +/-
// scale refinements). Tokens are grouped by color to keep the match compact;
// trails without an mtb:scale tag fall back to the neutral unrated color.
function buildOsmTrailColorExpression(): mapboxgl.Expression {
  const tokensByColor = new Map<string, string[]>();
  for (const [token, rating] of Object.entries(MTB_SCALE_RATING)) {
    const color = RATING_COLORS[rating] ?? UNRATED_COLOR;
    const tokens = tokensByColor.get(color) ?? [];
    tokens.push(token);
    tokensByColor.set(color, tokens);
  }
  const expr: unknown[] = ['match', ['get', 'mtb:scale']];
  for (const [color, tokens] of tokensByColor) {
    expr.push(tokens, color);
  }
  expr.push(UNRATED_COLOR);
  return expr as mapboxgl.Expression;
}

const OSM_TRAIL_COLOR_EXPRESSION = buildOsmTrailColorExpression();

// Attach the OSM trails tileset and its filtered line layers (white casing, the
// colored line, and a transparent wide tap target). Hidden by default — toggled
// from the "Map Layers" sidebar. Idempotent: skips existing source/layers.
// Inserted beneath the curated MTB layer (via beforeId) so curated content
// stays on top and curated clicks win over OSM clicks.
export function ensureOsmTrailsSource(map: mapboxgl.Map): void {
  try {
    ensureSource(map, OSM_TRAILS_SOURCE_ID, {
      type: 'vector',
      url: OSM_TRAILS_TILEJSON_URL,
    });

    const firstCuratedLayer = TRAIL_LAYERS.find((cfg) =>
      map.getLayer(cfg.layerId),
    );
    const beforeId = firstCuratedLayer?.layerId;

    // Exclude source ways represented by curated trails so they aren't stroked
    // twice and curated clicks win over the nationwide hit layer.
    const curatedIds = getMountainBikeTrails()
      .flatMap((t) => t.osmIds ?? [])
      .map(String);
    const baseFilter: mapboxgl.FilterSpecification =
      curatedIds.length > 0
        ? [
            'all',
            OSM_BIKE_TRAIL_FILTER,
            [
              '!',
              ['in', ['to-string', ['get', 'OSM_ID']], ['literal', curatedIds]],
            ],
          ]
        : OSM_BIKE_TRAIL_FILTER;

    const baseLine = {
      type: 'line' as const,
      source: OSM_TRAILS_SOURCE_ID,
      'source-layer': OSM_TRAILS_SOURCE_LAYER,
      minzoom: OSM_TRAILS_MIN_ZOOM,
      filter: baseFilter,
      layout: { ...ROUND_LINE, visibility: 'none' as const },
    };

    const lineLayers = [
      {
        id: OSM_TRAILS_CASING_LAYER_ID,
        paint: {
          'line-color': '#ffffff',
          'line-width': ['interpolate', ['linear'], ['zoom'], 9, 2, 14, 4.5],
          'line-opacity': 0.6,
        },
      },
      {
        id: OSM_TRAILS_LAYER_ID,
        paint: {
          'line-color': OSM_TRAIL_COLOR_EXPRESSION,
          'line-width': ['interpolate', ['linear'], ['zoom'], 9, 1, 14, 2.5],
          'line-opacity': 0.75,
        },
      },
      {
        id: OSM_TRAILS_HIT_LAYER_ID,
        paint: {
          'line-color': 'rgba(0,0,0,0)',
          'line-width': 14,
          'line-opacity': 0,
        },
      },
    ];

    for (const { id, paint } of lineLayers) {
      if (map.getLayer(id)) continue;
      map.addLayer(
        { ...baseLine, id, paint } as mapboxgl.LayerSpecification,
        beforeId,
      );
    }

    // Trailhead parking + information points (Maki icons), only once zoomed in
    // so the nationwide view isn't cluttered. Symbol collision thins them out.
    if (!map.getLayer(OSM_POI_LAYER_ID)) {
      map.addLayer({
        id: OSM_POI_LAYER_ID,
        type: 'symbol',
        source: OSM_TRAILS_SOURCE_ID,
        'source-layer': OSM_POI_SOURCE_LAYER,
        minzoom: 12,
        filter: OSM_POI_FILTER,
        layout: {
          visibility: 'none',
          'icon-image': OSM_POI_ICON_EXPRESSION,
          'icon-size': ['interpolate', ['linear'], ['zoom'], 12, 0.8, 16, 1.1],
          'icon-allow-overlap': false,
          'text-optional': true,
          'text-field': ['coalesce', ['get', 'name'], ''],
          'text-font': ['DIN Offc Pro Medium', 'Arial Unicode MS Regular'],
          'text-size': 11,
          'text-offset': [0, 1.1],
          'text-anchor': 'top',
          'text-max-width': 9,
        },
        paint: {
          'text-color': '#374151',
          'text-halo-color': '#ffffff',
          'text-halo-width': 1.2,
        },
      });
    }
  } catch (error) {
    console.error('Failed to attach OSM trails source/layer:', error);
  }
}

export function setOsmTrailsVisible(map: mapboxgl.Map, visible: boolean): void {
  setLayersVisibility(
    map,
    [
      OSM_TRAILS_CASING_LAYER_ID,
      OSM_TRAILS_LAYER_ID,
      OSM_TRAILS_HIT_LAYER_ID,
      OSM_POI_LAYER_ID,
    ],
    visible,
  );
}

// Anchor runtime overlays just beneath the first label so place/road names stay
// legible. Undefined when the style has no symbol layers — then there are no
// labels to obscure, so addLayer's default (append on top) is fine.
function firstSymbolLayerId(map: mapboxgl.Map): string | undefined {
  return map.getStyle().layers.find((l) => l.type === 'symbol')?.id;
}

// --- Classified bike network (Casual overlay) --------------------------------

// Built once: color by `class` via the shared match-expression builder.
const BIKE_NETWORK_COLOR = buildColorExpression(
  ['get', 'class'],
  Object.fromEntries(BIKE_NETWORK_CLASSES.map((c) => [c.key, c.color])),
);

// Two stacked sub-layers: a thin base tint (calm/caution streets) under a
// thicker infra layer (trails + bike lanes).
const BIKE_NETWORK_LAYERS: {
  id: string;
  classes: string[];
  width: mapboxgl.Expression;
  opacity: number;
}[] = [
  {
    id: BIKE_NETWORK_BASE_LAYER_ID,
    classes: BIKE_NETWORK_BASE_CLASSES,
    width: ['interpolate', ['linear'], ['zoom'], 11, 0.6, 16, 2.5],
    opacity: 0.65,
  },
  {
    id: BIKE_NETWORK_INFRA_LAYER_ID,
    classes: BIKE_NETWORK_INFRA_CLASSES,
    width: ['interpolate', ['linear'], ['zoom'], 11, 1.2, 16, 4],
    opacity: 0.9,
  },
];

// Attach the city's classified bike-network GeoJSON as the two stacked layers
// above. Hidden until toggled. Idempotent.
export function ensureBikeNetworkSource(map: mapboxgl.Map, url: string): void {
  try {
    ensureSource(map, BIKE_NETWORK_SOURCE_ID, { type: 'geojson', data: url });
    const beforeId = firstSymbolLayerId(map);
    for (const l of BIKE_NETWORK_LAYERS) {
      addLayerOnce(
        map,
        {
          id: l.id,
          type: 'line',
          source: BIKE_NETWORK_SOURCE_ID,
          filter: ['in', ['get', 'class'], ['literal', l.classes]],
          layout: { ...ROUND_LINE, visibility: 'none' },
          paint: {
            'line-color': BIKE_NETWORK_COLOR,
            'line-width': l.width,
            'line-opacity': l.opacity,
          },
        } as mapboxgl.LayerSpecification,
        beforeId,
      );
    }
  } catch (error) {
    console.error('Failed to attach bike network:', error);
  }
}

export function setBikeNetworkVisible(
  map: mapboxgl.Map,
  visible: boolean,
): void {
  setLayersVisibility(
    map,
    BIKE_NETWORK_LAYERS.map((l) => l.id),
    visible,
  );
}

// --- Inline (GeoJSON-backed) bike routes -------------------------------------

// Attach curated routes from one loaded GeoJSON source. Color, width, and
// selection state are data-driven so the renderer only evaluates one casing
// and one route layer regardless of how many routes a city has. Idempotent.
export function ensureInlineRoutes(
  map: mapboxgl.Map,
  collection: GeoJSON.FeatureCollection | null,
  routes: readonly BikeRoute[],
  beforeId: string | undefined,
): void {
  try {
    const routeIds = routeIdSet(routes);
    for (const route of routes) {
      for (const layerId of [`${route.id}-casing`, route.id]) {
        const existing = map.getLayer(layerId);
        if (existing) {
          map.removeLayer(layerId);
        }
      }
    }

    if (!collection) {
      return;
    }
    const data = inlineRouteData(collection, routeIds);
    if (data.features.length === 0) {
      return;
    }

    ensureSource(map, BIKE_ROUTE_SOURCE_ID, {
      type: 'geojson',
      data,
      maxzoom: 14,
      tolerance: 0.5,
      promoteId: 'id',
    });
    const color = routePropertyExpression(routes, 'color');
    const width = routePropertyExpression(routes, 'defaultWidth');

    addLayerOnce(
      map,
      {
        id: BIKE_ROUTE_CASING_LAYER_ID,
        type: 'line',
        source: BIKE_ROUTE_SOURCE_ID,
        layout: ROUND_LINE,
        paint: {
          'line-color': '#ffffff',
          'line-width': ['+', width, 2],
          'line-opacity': 0.3,
        },
      },
      beforeId,
    );
    addLayerOnce(
      map,
      {
        id: BIKE_ROUTE_LAYER_ID,
        type: 'line',
        source: BIKE_ROUTE_SOURCE_ID,
        layout: ROUND_LINE,
        paint: {
          'line-color': color,
          'line-width': width,
          'line-opacity': 0.2,
        },
      },
      beforeId,
    );
  } catch (error) {
    console.error('Failed to attach inline routes:', error);
  }
}

function routeIdSet(routes: readonly BikeRoute[]): Set<string> {
  return new Set(routes.map((route) => route.id));
}

/** The features of `collection` that are among the runtime routes. */
function inlineRouteData(
  collection: GeoJSON.FeatureCollection,
  routeIds: ReadonlySet<string>,
): GeoJSON.FeatureCollection {
  return {
    ...collection,
    features: collection.features.filter((feature) => {
      const id = feature.properties?.id;
      return typeof id === 'string' && routeIds.has(id);
    }),
  };
}

/** What `refreshMapContent` changed about the map's routes. */
export interface RefreshedRoutes {
  /** The route answer drawn, or null when none arrived or none applied. */
  routeCollection: GeoJSON.FeatureCollection | null;
  /** True when this answer created the route source and layers. */
  didAddRouteLayer: boolean;
}

/**
 * Fetches the curated trails and runtime routes again and swaps the new data
 * in, keeping layers, selection and camera. Only a trail source the map has
 * is refreshed. Routes are fetched whenever the map draws runtime routes: a
 * launch whose route request failed with no saved copy has no route source,
 * and the first answer creates it. A route answer with none of the routes
 * leaves the current lines in place, as a failed one does.
 */
export async function refreshMapContent(
  map: mapboxgl.Map,
  routesUrl: string | null | undefined,
  inlineRoutes: readonly BikeRoute[],
): Promise<RefreshedRoutes> {
  const trailLoads = TRAIL_LAYERS.flatMap((cfg) => {
    const { geojsonFallbackUrl, geojsonUrl, sourceId } = cfg;
    if (!sourceId || !geojsonUrl || !geojsonFallbackUrl) return [];
    if (!map.getSource(sourceId)) return [];
    return [loadCuratedGeojson(map, sourceId, geojsonUrl, geojsonFallbackUrl)];
  });
  const routeLoad = (async (): Promise<RefreshedRoutes> => {
    const unchanged = { routeCollection: null, didAddRouteLayer: false };
    if (!routesUrl || inlineRoutes.length === 0) return unchanged;
    const collection = await fetchRouteCollection(routesUrl);
    if (!collection) return unchanged;
    const data = inlineRouteData(collection, routeIdSet(inlineRoutes));
    if (data.features.length === 0) return unchanged;
    const source = map.getSource(BIKE_ROUTE_SOURCE_ID) as
      | mapboxgl.GeoJSONSource
      | undefined;
    if (source) {
      source.setData?.(data);
      return { routeCollection: collection, didAddRouteLayer: false };
    }
    ensureInlineRoutes(
      map,
      collection,
      inlineRoutes,
      routeLabelLayerId(map.getStyle().layers),
    );
    return {
      routeCollection: collection,
      didAddRouteLayer: Boolean(map.getLayer(BIKE_ROUTE_LAYER_ID)),
    };
  })();
  const [routes] = await Promise.all([routeLoad, ...trailLoads]);
  return routes;
}

// --- Selected OSM trail highlight --------------------------------------------
const OSM_HL_SOURCE_ID = 'osm-trail-highlight';
const OSM_HL_CASING_ID = 'osm-trail-highlight-casing';
const OSM_HL_LINE_ID = 'osm-trail-highlight-line';

export function clearOsmTrailHighlight(map: mapboxgl.Map): void {
  for (const id of [OSM_HL_LINE_ID, OSM_HL_CASING_ID]) {
    if (map.getLayer(id)) map.removeLayer(id);
  }
  if (map.getSource(OSM_HL_SOURCE_ID)) map.removeSource(OSM_HL_SOURCE_ID);
}

// Draw a bright highlight over the selected OSM way (white casing + blue line),
// the way curated routes are emphasised when selected.
export function highlightOsmTrail(
  map: mapboxgl.Map,
  lines: [number, number][][],
): void {
  clearOsmTrailHighlight(map);
  if (lines.length === 0) return;

  map.addSource(OSM_HL_SOURCE_ID, {
    type: 'geojson',
    data: {
      type: 'Feature',
      properties: {},
      geometry: { type: 'MultiLineString', coordinates: lines },
    },
  });
  map.addLayer({
    id: OSM_HL_CASING_ID,
    type: 'line',
    source: OSM_HL_SOURCE_ID,
    layout: ROUND_LINE,
    paint: { 'line-color': '#ffffff', 'line-width': 9, 'line-opacity': 0.9 },
  });
  map.addLayer({
    id: OSM_HL_LINE_ID,
    type: 'line',
    source: OSM_HL_SOURCE_ID,
    layout: ROUND_LINE,
    paint: { 'line-color': '#2563eb', 'line-width': 5, 'line-opacity': 1 },
  });
}

// Gather all loaded line geometry for an OSM way, keyed by its OSM id so a way
// split across vector tiles is reassembled. Falls back to the clicked feature's
// own geometry when there's no id or nothing else is loaded.
function collectOsmWayLines(
  map: mapboxgl.Map,
  osmId: unknown,
  clicked: mapboxgl.GeoJSONFeature,
): [number, number][][] {
  let features: GeoJSON.Feature[] = [];
  if (osmId != null) {
    features = map.querySourceFeatures(OSM_TRAILS_SOURCE_ID, {
      sourceLayer: OSM_TRAILS_SOURCE_LAYER,
      filter: ['==', ['get', 'OSM_ID'], osmId as string | number],
    });
  }
  if (features.length === 0) features = [clicked];

  const lines: [number, number][][] = [];
  for (const feature of features) {
    for (const line of linesOfFeature(feature)) {
      lines.push(line as [number, number][]);
    }
  }
  return lines;
}

/** Find the OSM way at a map tap and prepare its elevation lookup. */
export function osmTrailAtPoint(
  map: mapboxgl.Map,
  event: mapboxgl.MapMouseEvent,
) {
  if (!map.getLayer(OSM_TRAILS_HIT_LAYER_ID)) return null;
  const feature = map.queryRenderedFeatures(event.point, {
    layers: [OSM_TRAILS_HIT_LAYER_ID],
  })[0];
  if (!feature) return null;

  const props = feature.properties ?? {};
  const lines = collectOsmWayLines(map, props.OSM_ID, feature);
  const name =
    typeof props.name === 'string' && props.name.trim()
      ? props.name.trim()
      : 'Unnamed trail';
  return {
    lines,
    async loadProfile() {
      const precomputed = await lookupPrecomputedElevation(
        props.OSM_ID,
        event.lngLat.lng,
        event.lngLat.lat,
      ).catch(() => null);
      const profile = await buildOsmElevationProfile(
        lines,
        name,
        mapConfig.provider,
        precomputed,
      );
      return profile ? { ...profile, osm: osmTrailDetails(props) } : null;
    },
  };
}

export function hideStyleLayers(map: mapboxgl.Map, layerIds: string[]): void {
  for (const id of layerIds) {
    try {
      if (map.getLayer(id)) {
        map.setLayoutProperty(id, 'visibility', 'none');
      }
    } catch {
      // Layer may not exist in this style
    }
  }
}

// Hide orphan trail layers baked into the Studio style that the app doesn't
// manage. Idempotent and guarded — skips any that aren't present.
export function hideStrayStyleLayers(map: mapboxgl.Map): void {
  hideStyleLayers(map, STYLE_STRAY_LAYER_IDS);
}

export function initMtnBikeColors(map: mapboxgl.Map): void {
  for (const cfg of TRAIL_LAYERS) {
    try {
      if (map.getLayer(cfg.layerId)) {
        map.setPaintProperty(
          cfg.layerId,
          'line-color',
          buildColorExpression(matchKeyExpr(cfg), cfg.colorMap),
        );
      }
    } catch {
      // Layer may not exist yet
    }
  }
}

export function initMtnBikeLayers(map: mapboxgl.Map): void {
  for (const cfg of TRAIL_LAYERS) {
    const layer = map.getLayer(cfg.layerId) as
      | mapboxgl.LayerSpecification
      | undefined;
    if (!layer) continue;

    const source = (layer as { source?: string }).source ?? 'composite';
    const cId = casingId(cfg.layerId);
    const gId = glowId(cfg.layerId);

    // Insertion order matters: casing slides under the base layer and the
    // selection-only glow sits beneath the casing.
    const sublayers: {
      id: string;
      paint: mapboxgl.LineLayerSpecification['paint'];
      beforeId?: string;
    }[] = [
      {
        id: cId,
        paint: {
          'line-color': '#ffffff',
          'line-width': 5,
          'line-opacity': 0.5,
        },
        beforeId: cfg.layerId,
      },
      {
        id: gId,
        paint: {
          'line-color': '#ffffff',
          'line-width': 0,
          'line-opacity': 0,
          'line-blur': 10,
        },
        beforeId: cId,
      },
    ];
    for (const s of sublayers) {
      addLayerOnce(
        map,
        {
          id: s.id,
          type: 'line',
          source,
          ...(cfg.sourceLayer ? { 'source-layer': cfg.sourceLayer } : {}),
          layout:
            s.id === gId
              ? { ...ROUND_LINE_LIMIT, visibility: 'none' }
              : ROUND_LINE_LIMIT,
          paint: s.paint,
        },
        s.beforeId,
      );
    }

    map.setLayoutProperty(
      cfg.layerId,
      'line-cap',
      ROUND_LINE_LIMIT['line-cap'],
    );
    map.setLayoutProperty(
      cfg.layerId,
      'line-join',
      ROUND_LINE_LIMIT['line-join'],
    );
    map.setLayoutProperty(
      cfg.layerId,
      'line-round-limit',
      ROUND_LINE_LIMIT['line-round-limit'],
    );
    if (usesTrailFeatureState(cfg)) applyTrailStatePaint(map, cfg);

    // Restrict every source to the curated list. A source snapshot can contain
    // unnamed, retired, or non-MTB lines alongside the trails represented in
    // the sidebar; drawing those would create unselectable gray features. OSM
    // layers match by way id, while imported GIS layers match by raw name.
    let filter: mapboxgl.FilterSpecification;
    if (cfg.matchBy === 'osmId') {
      const curatedIds = getMountainBikeTrails()
        .flatMap((t) => t.osmIds ?? [])
        .map(String);
      filter = [
        'in',
        ['to-string', ['get', 'OSM_ID']],
        ['literal', curatedIds],
      ];
    } else {
      const curatedNames = getMountainBikeTrails().map(
        (trail) => trail.trailName,
      );
      const curatedFilter: mapboxgl.FilterSpecification = [
        'in',
        ['get', cfg.trailProp],
        ['literal', curatedNames],
      ];
      filter =
        mountainBikeConfig.hiddenTrails.length > 0
          ? [
              'all',
              curatedFilter,
              [
                '!',
                [
                  'in',
                  ['get', cfg.trailProp],
                  ['literal', mountainBikeConfig.hiddenTrails],
                ],
              ],
            ]
          : curatedFilter;
    }
    for (const id of [cfg.layerId, ...sublayers.map((s) => s.id)]) {
      if (map.getLayer(id)) {
        map.setFilter(id, filter);
      }
    }
  }
}

function setTrailOpacity(
  map: mapboxgl.Map,
  cfg: TrailLayerConfig,
  selectedTrailName: string | null,
): void {
  if (usesTrailFeatureState(cfg)) {
    setTrailStates(
      map,
      cfg.sourceId,
      new Map(
        selectedTrailName
          ? [
              [
                selectedTrailName,
                { selected: true, inArea: false, outOfArea: false },
              ],
            ]
          : [],
      ),
    );
    return;
  }

  const cId = casingId(cfg.layerId);
  const gId = glowId(cfg.layerId);

  if (selectedTrailName) {
    const sel = trailMatchExpr(cfg, selectedTrailName);
    map.setPaintProperty(cfg.layerId, 'line-opacity', ['case', sel, 0.9, 0.5]);
    map.setPaintProperty(cfg.layerId, 'line-width', ['case', sel, 4, 3]);

    if (map.getLayer(cId)) {
      map.setPaintProperty(cId, 'line-opacity', ['case', sel, 0.9, 0.5]);
      map.setPaintProperty(cId, 'line-width', ['case', sel, 6, 5]);
    }

    if (map.getLayer(gId)) {
      map.setLayoutProperty(gId, 'visibility', 'visible');
      map.setPaintProperty(gId, 'line-opacity', ['case', sel, 0.7, 0]);
      map.setPaintProperty(gId, 'line-width', ['case', sel, 24, 0]);
    }
  } else {
    map.setPaintProperty(cfg.layerId, 'line-opacity', 0.5);
    map.setPaintProperty(cfg.layerId, 'line-width', 3);

    if (map.getLayer(cId)) {
      map.setPaintProperty(cId, 'line-opacity', 0.5);
      map.setPaintProperty(cId, 'line-width', 5);
    }

    if (map.getLayer(gId)) {
      map.setPaintProperty(gId, 'line-opacity', 0);
      map.setPaintProperty(gId, 'line-width', 0);
      map.setLayoutProperty(gId, 'visibility', 'none');
    }
  }
}

export function updateMtnBikeOpacity(
  map: mapboxgl.Map,
  selectedTrailName: string | null,
): void {
  for (const cfg of TRAIL_LAYERS) {
    try {
      if (map.getLayer(cfg.layerId)) {
        setTrailOpacity(map, cfg, selectedTrailName);
      }
    } catch {
      // Layer may not exist yet
    }
  }
}

export function highlightMtnBikeArea(
  map: mapboxgl.Map,
  trails: MountainBikeTrail[],
  areaName: string,
): void {
  const matchedTrails = trails.filter(
    (t) => t.recArea === areaName || regionOf(t) === areaName,
  );
  if (matchedTrails.length === 0) return;

  for (const cfg of TRAIL_LAYERS) {
    if (!map.getLayer(cfg.layerId)) continue;

    if (usesTrailFeatureState(cfg)) {
      const matched = new Set(matchedTrails.map((t) => t.trailName));
      setTrailStates(
        map,
        cfg.sourceId,
        new Map(
          trails.map((t) => [
            t.trailName,
            {
              selected: false,
              inArea: matched.has(t.trailName),
              outOfArea: !matched.has(t.trailName),
            },
          ]),
        ),
      );
      continue;
    }

    // Boolean: is this feature one of the area's trails?
    const inArea = areaMatchExpr(cfg, matchedTrails);

    const cId = casingId(cfg.layerId);
    const gId = glowId(cfg.layerId);

    try {
      map.setPaintProperty(cfg.layerId, 'line-opacity', [
        'case',
        inArea,
        0.9,
        0.4,
      ]);
      map.setPaintProperty(cfg.layerId, 'line-width', ['case', inArea, 3, 3]);

      if (map.getLayer(cId)) {
        map.setPaintProperty(cId, 'line-opacity', ['case', inArea, 0.6, 0.4]);
        map.setPaintProperty(cId, 'line-width', ['case', inArea, 5, 5]);
      }

      if (map.getLayer(gId)) {
        map.setPaintProperty(gId, 'line-opacity', 0);
        map.setPaintProperty(gId, 'line-width', 0);
        map.setLayoutProperty(gId, 'visibility', 'none');
      }
    } catch (error) {
      console.error('Error highlighting mountain bike area:', error);
    }
  }
}

// Recorded ride layer management
const RIDE_SOURCE_ID = 'recorded-ride';
const RIDE_LINE_ID = 'recorded-ride-line';
const RIDE_CASING_ID = 'recorded-ride-casing';
const RIDE_LINE_COLOR = '#ff6b35';

function rideGeometry(
  segments: [number, number][][],
): GeoJSON.Feature<GeoJSON.MultiLineString> {
  return {
    type: 'Feature',
    properties: {},
    geometry: {
      type: 'MultiLineString',
      coordinates: segments.filter((segment) => segment.length >= 2),
    },
  };
}

export function addRideLayer(
  map: mapboxgl.Map,
  segments: [number, number][][],
): void {
  removeRideLayer(map);

  map.addSource(RIDE_SOURCE_ID, {
    type: 'geojson',
    data: rideGeometry(segments),
  });

  // A white casing keeps the track legible where it runs along a route of a
  // similar colour (the orange ride line over the red Zoo Loop, for one): the
  // two lines otherwise merge into a single wider stroke.
  map.addLayer({
    id: RIDE_CASING_ID,
    type: 'line',
    source: RIDE_SOURCE_ID,
    layout: ROUND_LINE,
    paint: {
      'line-color': '#ffffff',
      'line-width': 8,
      'line-opacity': 0.9,
    },
  });
  map.addLayer({
    id: RIDE_LINE_ID,
    type: 'line',
    source: RIDE_SOURCE_ID,
    layout: ROUND_LINE,
    paint: {
      'line-color': RIDE_LINE_COLOR,
      'line-width': 4,
      'line-opacity': 0.95,
    },
  });
}

export function updateRideLayer(
  map: mapboxgl.Map,
  segments: [number, number][][],
): void {
  const source = map.getSource(RIDE_SOURCE_ID) as
    | mapboxgl.GeoJSONSource
    | undefined;
  if (source) {
    source.setData(rideGeometry(segments));
  } else if (map.isStyleLoaded()) {
    addRideLayer(map, segments);
  }
  // Mid style swap (the basemap coming back) the style rejects new sources;
  // the next fix adds the track to the new style.
}

export function removeRideLayer(map: mapboxgl.Map): void {
  if (map.getLayer(RIDE_LINE_ID)) map.removeLayer(RIDE_LINE_ID);
  if (map.getLayer(RIDE_CASING_ID)) map.removeLayer(RIDE_CASING_ID);
  if (map.getSource(RIDE_SOURCE_ID)) map.removeSource(RIDE_SOURCE_ID);
}

// Trail auto-detection: given a GPS coordinate, returns the trail name at that
// point using a screen-space tolerance, or null if not on any trail.
export function detectTrailAtPoint(
  map: mapboxgl.Map,
  lngLat: [number, number],
): string | null {
  const point = map.project(new mapboxgl.LngLat(lngLat[0], lngLat[1]));

  // If the point is off-screen, we can't query rendered features
  const canvas = map.getCanvas();
  if (
    point.x < 0 ||
    point.y < 0 ||
    point.x > canvas.width ||
    point.y > canvas.height
  ) {
    return null;
  }

  const features = queryNearbyLineFeatures(
    map,
    point,
    TRAIL_LAYERS.map((cfg) => cfg.layerId),
  );
  if (features.length === 0) return null;

  const feature = features[0];
  const layerId = feature.layer?.id;
  if (!layerId) return null;

  // Find the matching TRAIL_LAYERS config to get the correct property name
  const cfg = TRAIL_LAYERS.find((c) => c.layerId === layerId);
  if (!cfg) return null;

  const rawName = feature.properties?.[cfg.trailProp];
  if (!rawName) return null;

  // osmId-matched layers carry a raw OSM_ID; resolve it to the curated trail
  // name (same as the map-click handler) so auto-detect dispatches a real
  // trailName, not a numeric id that can't be looked up.
  if (cfg.matchBy === 'osmId') {
    return trailNameForOsmId(rawName);
  }

  return rawName;
}

// Geocoding utility
export async function geocodeAddress(
  address: string,
  provider: Pick<MapProviderConfig, 'accessToken' | 'geocoderUrl'>,
): Promise<[number, number] | null> {
  try {
    const response = await fetch(
      fillUrlTemplate(provider.geocoderUrl, {
        accessToken: provider.accessToken,
        query: address,
      }),
    );

    if (!response.ok) {
      throw new Error('Geocoding request failed');
    }

    const data = await response.json();

    if (data.features && data.features.length > 0) {
      const [lng, lat] = data.features[0].center;
      return [lng, lat];
    }
    return null;
  } catch (error) {
    console.error('Error geocoding address:', error);
    return null;
  }
}
