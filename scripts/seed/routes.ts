import type { Payload } from 'payload';
import { isDeepStrictEqual } from 'node:util';
import type { BikeRoute } from '../../src/data/bike-routes';
import type { Route } from '../../src/payload-types';
import type { CityId } from '../../src/data/cities/types';
import type { MultiLineString } from './shared';

export interface ImportedRoute {
  city: CityId;
  geom: MultiLineString;
  route: BikeRoute;
  sourceFeatureCount: number;
  sourcePath: string;
  sourceSha256: string;
}

export interface StudioRoute {
  city: CityId;
  route: BikeRoute;
}

export type RouteSyncResult = 'created' | 'preserved' | 'unchanged' | 'updated';

/** Upsert one database-owned imported route by its stable city + route id. */
export async function upsertImportedRoute(
  payload: Payload,
  input: ImportedRoute,
): Promise<RouteSyncResult> {
  const { city, geom, route } = input;
  const data = {
    _status: 'published' as const,
    bounds: route.defaultBounds,
    city,
    color: route.color,
    defaultWidth: route.defaultWidth,
    description: route.description,
    distance: route.distance,
    geom: geom as unknown as Route['geom'],
    geometrySource: 'imported' as const,
    kind: route.kind ?? 'ride',
    name: route.name,
    opacity: route.opacity,
    reverseArrowBounds: route.reverseArrowBounds,
    reverseDirection: route.reverseDirection ?? false,
    routeId: route.id,
    sourceFeatureCount: input.sourceFeatureCount,
    sourcePath: input.sourcePath,
    sourceSha256: input.sourceSha256,
    sourceTrail: null,
  };
  const existing = await findRoute(payload, city, route.id);

  if (existing) {
    // A curator can replace the imported geometry in the editor.
    if (isCuratorOwned(existing)) {
      return 'preserved';
    }
    if (isCurrent(existing, data)) {
      return 'unchanged';
    }
    await payload.update({
      collection: 'routes',
      id: existing.id,
      data,
    });
    return 'updated';
  }

  await payload.create({
    collection: 'routes',
    data: {
      ...data,
      featured: route.featured ?? true,
      isDirectional: route.isDirectional ?? false,
    },
  });
  return 'created';
}

/** Ensure one legacy Studio-backed route has a database-owned public record. */
export async function upsertStudioRoute(
  payload: Payload,
  { city, route }: StudioRoute,
): Promise<RouteSyncResult> {
  const data = {
    _status: 'published' as const,
    bounds: route.defaultBounds,
    city,
    color: route.color,
    defaultWidth: route.defaultWidth,
    description: route.description,
    distance: route.distance,
    geom: null,
    geometrySource: 'studio' as const,
    kind: route.kind ?? 'ride',
    name: route.name,
    opacity: route.opacity,
    reverseArrowBounds: route.reverseArrowBounds,
    reverseDirection: route.reverseDirection ?? false,
    routeId: route.id,
    sourceFeatureCount: null,
    sourcePath: null,
    sourceSha256: null,
    sourceTrail: null,
  };
  const existing = await findRoute(payload, city, route.id);

  if (existing) {
    // Imported, trail-linked, and composed geometry are deliberate migrations
    // away from Studio. A deploy must never switch any of them back. An
    // imported row with no geometry is not a usable migration, so repair that
    // partial state.
    const hasImportedGeometry =
      existing.geometrySource === 'imported' && existing.geom != null;
    if (isCuratorOwned(existing) || hasImportedGeometry) {
      return 'preserved';
    }
    if (isCurrent(existing, data)) {
      return 'unchanged';
    }
    await payload.update({ collection: 'routes', id: existing.id, data });
    return 'updated';
  }

  await payload.create({
    collection: 'routes',
    data: {
      ...data,
      featured: route.featured ?? true,
      isDirectional: route.isDirectional ?? false,
    },
  });
  return 'created';
}

/** Geometry sources only a curator picks, which no seed may overwrite. */
function isCuratorOwned(existing: Route): boolean {
  return (
    existing.geometrySource === 'trail' ||
    existing.geometrySource === 'composed' ||
    existing.geometrySource === 'drawn'
  );
}

async function findRoute(
  payload: Payload,
  city: CityId,
  routeId: string,
): Promise<Route | undefined> {
  const existing = await payload.find({
    collection: 'routes',
    depth: 0,
    limit: 1,
    pagination: false,
    where: {
      and: [{ city: { equals: city } }, { routeId: { equals: routeId } }],
    },
  });
  return existing.docs[0];
}

function isCurrent(
  existing: Route,
  expected: Record<string, unknown>,
): boolean {
  const scalarFields = [
    'city',
    'color',
    'defaultWidth',
    'description',
    'distance',
    'geometrySource',
    'kind',
    'name',
    'opacity',
    'reverseDirection',
    'routeId',
    'sourceFeatureCount',
    'sourcePath',
    'sourceSha256',
    'sourceTrail',
  ] as const;
  return (
    scalarFields.every((field) =>
      expected[field] == null
        ? existing[field] == null
        : existing[field] === expected[field],
    ) &&
    isDeepStrictEqual(existing.geom ?? null, expected.geom ?? null) &&
    isDeepStrictEqual(existing.bounds ?? null, expected.bounds ?? null) &&
    isDeepStrictEqual(
      existing.reverseArrowBounds ?? null,
      expected.reverseArrowBounds ?? null,
    )
  );
}
