// Shared DEM tile primitives used by the elevation samplers: dem.ts
// (pre-cached local z13 tiles for ride correction), osm-elevation.ts (live
// tiles for the OSM trail pane), and payload/osm/terrain.ts (the server-side
// trail measurer). Each keeps its own tile fetch + cache — only the encoding,
// the tile URL, and the Web Mercator tile math are shared.
//
// scripts/*.py decode Mapbox Terrain-RGB with their own copy of the formula in
// `decodeElevationMeters`; change them together.

import {
  type DemEncoding,
  type DemSource,
  fillUrlTemplate,
} from '@/config/map-provider';

export const TERRAIN_TILE_SIZE = 256;
export const OSM_TERRAIN_ZOOM = 14;
const MAX_MERCATOR_LAT = 85.05112878;

/** Decode one DEM pixel to elevation in meters. */
export function decodeElevationMeters(
  r: number,
  g: number,
  b: number,
  encoding: DemEncoding,
): number {
  return encoding === 'terrarium'
    ? r * 256 + g + b / 256 - 32768
    : -10000 + (r * 65536 + g * 256 + b) * 0.1;
}

/** The URL of one DEM tile. */
export function demTileUrl(
  dem: DemSource,
  tile: { x: number; y: number; z: number },
  accessToken: string,
): string {
  return fillUrlTemplate(dem.tiles, { ...tile, accessToken });
}

export interface TilePixel {
  x: number; // tile column
  y: number; // tile row
  px: number; // pixel column within the tile
  py: number; // pixel row within the tile
}

/** Convert lng/lat to tile coordinates + pixel offset at the given zoom. */
export function lngLatToTilePixel(
  lng: number,
  lat: number,
  zoom: number,
  tileSize: number = TERRAIN_TILE_SIZE,
): TilePixel {
  const scale = tileSize * 2 ** zoom;
  const clampWorld = (pixel: number) =>
    Math.min(scale - 1, Math.max(0, Math.floor(pixel)));
  const worldX = clampWorld(((lng + 180) / 360) * scale);
  const mercatorLat = Math.max(
    -MAX_MERCATOR_LAT,
    Math.min(MAX_MERCATOR_LAT, lat),
  );
  const sinLat = Math.sin((mercatorLat * Math.PI) / 180);
  const worldY = clampWorld(
    (0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI)) * scale,
  );
  const x = Math.floor(worldX / tileSize);
  const y = Math.floor(worldY / tileSize);
  return {
    x,
    y,
    px: worldX % tileSize,
    py: worldY % tileSize,
  };
}
