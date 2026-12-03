import { describe, expect, it } from 'vitest';
import type { DemSource } from '@/config/map-provider';
import { mapboxProvider, trailMeasurementDem } from '@/config/map-provider';
import { decodeElevationMeters, demTileUrl } from './elevation-tiles';

describe('decodeElevationMeters', () => {
  it('decodes Mapbox Terrain-RGB', () => {
    // -10000 + (R*65536 + G*256 + B) * 0.1
    expect(decodeElevationMeters(0, 0, 0, 'mapbox')).toBeCloseTo(-10000);
    expect(decodeElevationMeters(1, 134, 160, 'mapbox')).toBeCloseTo(0);
    // 0x01 0x8E 0x3C → 101 948 → 194.8 m
    expect(decodeElevationMeters(1, 142, 60, 'mapbox')).toBeCloseTo(194.8);
  });

  it('decodes Terrarium', () => {
    // R*256 + G + B/256 - 32768
    expect(decodeElevationMeters(128, 0, 0, 'terrarium')).toBe(0);
    expect(decodeElevationMeters(128, 194, 128, 'terrarium')).toBe(194.5);
    expect(decodeElevationMeters(127, 255, 0, 'terrarium')).toBe(-1);
  });
});

describe('demTileUrl', () => {
  it('builds the Terrain-RGB tile URL the samplers have always requested', () => {
    expect(
      demTileUrl(trailMeasurementDem, { x: 4310, y: 6504, z: 14 }, 'pk.abc'),
    ).toBe(
      'https://api.mapbox.com/v4/mapbox.terrain-rgb/14/4310/6504.pngraw?access_token=pk.abc',
    );
  });

  it('gives every city the measurement DEM today', () => {
    expect(mapboxProvider().dem).toBe(trailMeasurementDem);
  });

  it('leaves a template without a token placeholder alone', () => {
    const selfHosted: DemSource = {
      tiles: 'https://tiles.example.org/dem/{z}/{x}/{y}.png',
      encoding: 'terrarium',
      tileSize: 512,
      maxzoom: 12,
    };
    expect(demTileUrl(selfHosted, { x: 1, y: 2, z: 3 }, 'pk.abc')).toBe(
      'https://tiles.example.org/dem/3/1/2.png',
    );
  });
});
