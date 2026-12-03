import { faRoute } from '@fortawesome/free-solid-svg-icons';
import { readRelationshipId } from '@/payload/relationship-id';
import { parseGeographicBounds } from '@/utils/geographic-bounds';
import {
  parseTrailGeometry,
  toTrailGeometry,
  type TrailGeometry,
} from '@/payload/osm/geometry';
import type {
  BikeRoute,
  RouteGeometrySource,
  RouteKind,
} from '@/data/bike-routes';

export interface StoredRoute {
  bounds?: null | unknown;
  color?: null | string;
  defaultWidth?: null | number;
  description?: null | string;
  isDirectional?: null | boolean;
  distance?: null | number;
  featured?: null | boolean;
  geom?: null | unknown;
  geometrySource?: null | RouteGeometrySource;
  kind?: null | RouteKind;
  name?: null | string;
  opacity?: null | number;
  reverseArrowBounds?: null | unknown;
  reverseDirection?: null | boolean;
  routeId?: null | string;
  sourceFeatureCount?: null | number;
  sourceTrail?: null | number | string | { id?: number | string };
}

export interface StoredRouteTrail {
  bounds?: null | unknown;
  distance?: null | number;
  geom?: null | unknown;
}

export interface RouteFeatureCollection {
  features: {
    geometry: TrailGeometry;
    properties: { id: string; sourceFeatureCount?: number };
    type: 'Feature';
  }[];
  type: 'FeatureCollection';
}

/** Convert published Payload rows into the client map's GeoJSON contract. */
export function routeFeatureCollection(
  routes: StoredRoute[],
  sourceTrails: ReadonlyMap<string, StoredRouteTrail> = new Map(),
): RouteFeatureCollection {
  const features = routes.flatMap((route) => {
    const geometry = geometryFor(route, sourceTrails);
    if (!geometry || !route.routeId) {
      return [];
    }
    return [
      {
        geometry,
        properties: {
          id: route.routeId,
          ...(typeof route.sourceFeatureCount === 'number'
            ? { sourceFeatureCount: route.sourceFeatureCount }
            : {}),
        },
        type: 'Feature' as const,
      },
    ];
  });

  return { features, type: 'FeatureCollection' };
}

/** Convert the same rows into the display model consumed by Casual mode. */
export function publicBikeRoutes(
  routes: StoredRoute[],
  sourceTrails: ReadonlyMap<string, StoredRouteTrail> = new Map(),
): BikeRoute[] {
  return routes.flatMap((route) => {
    if (
      !route.routeId ||
      !route.name ||
      (route.geometrySource !== 'studio' && !geometryFor(route, sourceTrails))
    ) {
      return [];
    }
    const trail = trailFor(route, sourceTrails);
    const bounds =
      parseGeographicBounds(trail?.bounds) ??
      parseGeographicBounds(route.bounds);
    const reverseBounds = reverseBoundsFor(route.reverseArrowBounds);
    return [
      {
        id: route.routeId,
        name: route.name,
        color: route.color || '#2563EB',
        description: route.description || '',
        icon: faRoute,
        defaultWidth: route.defaultWidth ?? 8,
        opacity: route.opacity ?? 1,
        distance: trail?.distance ?? route.distance ?? 0,
        featured: route.featured === true,
        geometrySource: route.geometrySource ?? 'imported',
        ...(route.kind ? { kind: route.kind } : {}),
        ...(route.isDirectional ? { isDirectional: true } : {}),
        ...(route.reverseDirection ? { reverseDirection: true } : {}),
        ...(bounds ? { defaultBounds: bounds } : {}),
        ...(reverseBounds ? { reverseArrowBounds: reverseBounds } : {}),
      },
    ];
  });
}

export function sourceTrailId(route: StoredRoute): string | null {
  const id = readRelationshipId(route.sourceTrail);
  return id === null ? null : String(id);
}

function trailFor(
  route: StoredRoute,
  sourceTrails: ReadonlyMap<string, StoredRouteTrail>,
): StoredRouteTrail | undefined {
  if (route.geometrySource !== 'trail') {
    return undefined;
  }
  const id = sourceTrailId(route);
  return id ? sourceTrails.get(id) : undefined;
}

function geometryFor(
  route: StoredRoute,
  sourceTrails: ReadonlyMap<string, StoredRouteTrail>,
): TrailGeometry | null {
  if (route.geometrySource === 'studio') return null;
  const geom =
    route.geometrySource === 'trail'
      ? trailFor(route, sourceTrails)?.geom
      : route.geom;
  const parsed = parseTrailGeometry(geom);
  return parsed.ok ? toTrailGeometry(parsed.parts) : null;
}

function reverseBoundsFor(
  value: unknown,
): [number, number, number, number][] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const bounds = value.flatMap((candidate) => {
    const parsed = parseGeographicBounds(candidate);
    return parsed ? [parsed] : [];
  });
  return bounds.length > 0 ? bounds : undefined;
}
