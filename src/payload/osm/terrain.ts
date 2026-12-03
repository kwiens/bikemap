/**
 * Server-side terrain sampling from `trailMeasurementDem` (Mapbox Terrain-RGB).
 *
 * The browser version of this (src/utils/osm-elevation.ts) decodes tiles with
 * an `Image` and a canvas, neither of which exists in Node — so tile decoding is
 * reimplemented here on `sharp`. Everything else is deliberately shared: the
 * same tile source, the same zoom, the same RGB decode, and the same downstream
 * `computeElevation` / `pointsToElevationProfile`. A profile built here matches
 * what the client computes for the same line, and what the Python port writes.
 */
import sharp from 'sharp';
import { lengthMeters } from './assemble';
import { trailMeasurementDem as DEM } from '@/config/map-provider';
import {
  decodeElevationMeters,
  demTileUrl,
  lngLatToTilePixel,
  OSM_TERRAIN_ZOOM,
} from '@/utils/elevation-tiles';
import { haversineDistance } from '@/utils/ride-stats';

const TILE_REQUEST_TIMEOUT_MS = 10_000;
const MAX_CACHED_TILES = 128;
const TILE_BATCH_SIZE = 8;
/** Resample so climb isn't undercounted between sparse OSM nodes. */
const SAMPLE_STEP_M = 20;
/** Caps the work one save can trigger; longer trails are sampled coarsely. */
const MAX_SAMPLES = 8000;

/** The point shape `pointsToElevationProfile` and `computeElevation` consume. */
export interface TerrainPoint {
  altitude: number | null;
  lat: number;
  lng: number;
}

interface DecodedTile {
  channels: number;
  data: Buffer;
}

/**
 * Bounded cache of recently used tiles. Trails in one recreation area share tiles, so an
 * editor working through an area mostly hits this after the first save.
 *
 * Only *answers* belong in here. A cached null must mean "the DEM has nothing
 * at this tile", never "the network was unwell once" — the cache outlives every
 * save, so a transient failure left in it would report a trail as having no
 * elevation until the server is restarted, with only measure.ts's warning to
 * say so.
 */
const tileCache = new Map<string, Promise<DecodedTile | null>>();

/** Drops every cached tile. For processes that outlive the data, and tests. */
export function clearTileCache(): void {
  tileCache.clear();
}

async function loadTile(
  x: number,
  y: number,
  token: string,
): Promise<DecodedTile | null> {
  const key = `${OSM_TERRAIN_ZOOM}/${x}/${y}`;
  const cached = tileCache.get(key);
  if (cached) {
    tileCache.delete(key);
    tileCache.set(key, cached);
    return cached;
  }

  const request = (async (): Promise<DecodedTile | null> => {
    const response = await fetch(
      demTileUrl(DEM, { x, y, z: OSM_TERRAIN_ZOOM }, token),
      { signal: AbortSignal.timeout(TILE_REQUEST_TIMEOUT_MS) },
    );
    if (!response.ok) {
      // 404 is the DEM saying there is nothing here — ocean, or outside
      // coverage. That answer is stable, so it caches. Any other status is the
      // service having a moment, and must not be mistaken for an answer.
      if (response.status === 404) {
        return null;
      }
      throw new Error(`Terrain tile ${key} returned HTTP ${response.status}`);
    }
    const { data, info } = await sharp(
      Buffer.from(await response.arrayBuffer()),
    )
      .raw()
      .toBuffer({ resolveWithObject: true });
    if (
      info.width !== DEM.tileSize ||
      info.height !== DEM.tileSize ||
      info.channels < 3
    ) {
      throw new Error(`Invalid RGB data for terrain tile ${key}`);
    }
    return { channels: info.channels, data };
  })();

  // The caller still gets null rather than a throw — a terrain blip shouldn't
  // fail an editor's save, and the affected samples are treated as missing.
  // Dropping the entry on the way past is what lets a later save retry; the
  // identity check keeps a late failure from evicting a newer attempt's entry.
  const settled: Promise<DecodedTile | null> = request.catch(() => {
    if (tileCache.get(key) === settled) {
      tileCache.delete(key);
    }
    return null;
  });

  tileCache.set(key, settled);
  if (tileCache.size > MAX_CACHED_TILES) {
    const oldest = tileCache.keys().next().value;
    if (oldest !== undefined) tileCache.delete(oldest);
  }
  return settled;
}

function validSampleBudget(value: number): boolean {
  return Number.isInteger(value) && value >= 2 && value <= MAX_SAMPLES;
}

/**
 * Plans intermediate samples before allocating them, retaining every vertex.
 * Returns no samples if the original vertices alone exceed the budget. That
 * must mean unavailable elevation, not a simplified line with lost climbs.
 */
export function densify(
  line: [number, number][],
  stepMeters: number = SAMPLE_STEP_M,
  maxSamples: number = MAX_SAMPLES,
): [number, number][] {
  if (
    !validSampleBudget(maxSamples) ||
    !Number.isFinite(stepMeters) ||
    stepMeters <= 0 ||
    line.length > maxSamples
  ) {
    return [];
  }
  if (line.length < 2) {
    return [...line];
  }

  // Count desired *extra* points in O(vertices), without building the fine
  // line. Very long segments therefore cost the same planning work as short
  // ones. Original vertices have first claim on the budget.
  const extras: number[] = [];
  let wanted = 0;
  for (let i = 1; i < line.length; i++) {
    const [lng1, lat1] = line[i - 1];
    const [lng2, lat2] = line[i];
    const extra = Math.max(
      0,
      Math.floor(haversineDistance(lat1, lng1, lat2, lng2) / stepMeters) - 1,
    );
    if (!Number.isFinite(extra)) {
      return [];
    }
    extras.push(extra);
    wanted += extra;
  }
  if (!Number.isFinite(wanted)) {
    return [];
  }
  const available = maxSamples - line.length;
  const scale = wanted > available ? available / wanted : 1;
  let cumulativeWanted = 0;
  let allocated = 0;
  const out: [number, number][] = [line[0]];
  for (let i = 1; i < line.length; i++) {
    const [lng1, lat1] = line[i - 1];
    const [lng2, lat2] = line[i];
    cumulativeWanted += extras[i - 1];
    // Round the running total rather than each segment's share. Otherwise
    // many segments wanting one point each can all round down to zero.
    const target =
      i === line.length - 1
        ? Math.min(available, wanted)
        : Math.min(available, Math.floor(cumulativeWanted * scale));
    const extra = target - allocated;
    allocated = target;
    const steps = 1 + extra;
    for (let k = 1; k <= steps; k++) {
      const t = k / steps;
      out.push([lng1 + (lng2 - lng1) * t, lat1 + (lat2 - lat1) * t]);
    }
  }
  return out;
}

/**
 * Samples elevation along one continuous line, densified to the DEM's
 * resolution.
 *
 * The line must be continuous: densification walks straight between successive
 * coordinates, so a line spanning a gap gets samples on ground the trail never
 * touches. Disconnected trails go through {@link sampleTerrainParts}.
 *
 * Returns null when no terrain could be read at all — the caller should report
 * "elevation unavailable" rather than store a flat line implying zero climb.
 */
export async function sampleTerrain(
  line: [number, number][],
  token: string,
  maxSamples: number = MAX_SAMPLES,
): Promise<TerrainPoint[] | null> {
  if (line.length < 2 || !token) {
    return null;
  }

  const sampled = densify(line, SAMPLE_STEP_M, maxSamples);
  if (sampled.length === 0) {
    return null;
  }

  const needed = new Map<string, { x: number; y: number }>();
  for (const [lng, lat] of sampled) {
    const ref = lngLatToTilePixel(lng, lat, OSM_TERRAIN_ZOOM, DEM.tileSize);
    needed.set(`${ref.x}/${ref.y}`, { x: ref.x, y: ref.y });
  }

  const tiles = new Map<string, DecodedTile | null>();
  const entries = [...needed];
  // At most one tile per sample, fetched in batches so a long line does not
  // open thousands of connections at once.
  for (let index = 0; index < entries.length; index += TILE_BATCH_SIZE) {
    await Promise.all(
      entries
        .slice(index, index + TILE_BATCH_SIZE)
        .map(async ([key, { x, y }]) => {
          tiles.set(key, await loadTile(x, y, token));
        }),
    );
  }

  let read = 0;
  const points: TerrainPoint[] = sampled.map(([lng, lat]) => {
    const ref = lngLatToTilePixel(lng, lat, OSM_TERRAIN_ZOOM, DEM.tileSize);
    const tile = tiles.get(`${ref.x}/${ref.y}`);
    if (!tile) {
      return { altitude: null, lat, lng };
    }
    const offset = (ref.py * DEM.tileSize + ref.px) * tile.channels;
    read += 1;
    return {
      altitude: decodeElevationMeters(
        tile.data[offset],
        tile.data[offset + 1],
        tile.data[offset + 2],
        DEM.encoding,
      ),
      lat,
      lng,
    };
  });

  return read === 0 ? null : points;
}

/**
 * Samples each part of a disconnected trail on its own.
 *
 * A trail in two pieces has terrain between them that the trail never crosses —
 * a valley, or the far side of a ridge. Sampling the parts as one line walks
 * that ground and books its descent and climb as the trail's own, so parts are
 * kept apart here and only combined once each has been measured.
 *
 * {@link MAX_SAMPLES} is a budget for the whole trail. Original vertices are
 * reserved first, and spare samples are split in proportion to part lengths.
 * If the vertices cannot fit, elevation is unavailable for the whole trail;
 * no part is silently discarded to make room for another.
 *
 * Returns one entry per part, in the order given, so a caller can tell which
 * part each came from; a part too short to draw, or that read no terrain, is
 * null. Returns null when nothing could be read at all.
 */
export async function sampleTerrainParts(
  parts: [number, number][][],
  token: string,
  maxSamples: number = MAX_SAMPLES,
): Promise<(TerrainPoint[] | null)[] | null> {
  if (!validSampleBudget(maxSamples) || !token) {
    return null;
  }
  const usable = parts
    .map((part, index) => ({ index, part }))
    .filter(({ part }) => part.length >= 2);
  const vertices = usable.reduce((sum, { part }) => sum + part.length, 0);
  if (usable.length === 0 || vertices > maxSamples) {
    return null;
  }

  const lengths = usable.map(({ part }) => lengthMeters([part]));
  const total = lengths.reduce((sum, meters) => sum + meters, 0);
  if (!Number.isFinite(total)) {
    return null;
  }
  const spare = maxSamples - vertices;
  let cumulativeShare = 0;
  let allocated = 0;

  const sampled: (TerrainPoint[] | null)[] = parts.map(() => null);
  for (const [index, { index: partIndex, part }] of usable.entries()) {
    const share = total > 0 ? lengths[index] / total : 1 / usable.length;
    // Reserve all original vertices across all parts first. Otherwise giving
    // every short part a minimum of two can overrun the whole-trail budget.
    cumulativeShare += share;
    const target =
      index === usable.length - 1
        ? spare
        : Math.min(spare, Math.floor(spare * cumulativeShare));
    const extra = target - allocated;
    allocated = target;
    sampled[partIndex] = await sampleTerrain(part, token, part.length + extra);
  }

  return sampled.some((points) => points !== null) ? sampled : null;
}
