import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import repairData from '@/migrations/data/20260921_152202_cherokee_trail_geometry.json';
import measurementsJson from './trail-measurements.json';

interface TrailFeature {
  geometry: unknown;
  properties: { Trail: string };
}

const collection = JSON.parse(
  readFileSync(
    path.join(process.cwd(), 'public/data/chattanooga/trails.geojson'),
    'utf8',
  ),
) as { features: TrailFeature[] };

const profile = JSON.parse(
  readFileSync(
    path.join(
      process.cwd(),
      'public/data/elevation/chattanooga/cherokee-trail.json',
    ),
    'utf8',
  ),
) as unknown;

describe('Cherokee Trail geometry repair migration', () => {
  // The migration is immutable, but measurements are not: they are re-derived
  // whenever the measuring code changes, and an existing database catches up
  // through `pnpm backfill:elevation -- --force`. So it must agree with the
  // prepared import on what it imported — the line, bounds and identity — not
  // on the numbers measured from it.
  it('keeps its forward repair in sync with the prepared geometry', () => {
    const repair = repairData[0];
    const feature = collection.features.find(
      (candidate) => candidate.properties.Trail === repair.trailName,
    );
    const measurement = measurementsJson['Cherokee Trail'];

    expect(repairData).toHaveLength(1);
    expect(profile).toBeTruthy();
    expect(repair).toEqual(
      expect.objectContaining({
        bounds: measurement.defaultBounds,
        geom: feature?.geometry,
        trailName: 'Cherokee Trail',
      }),
    );
    expect(repair.geom.coordinates).toHaveLength(1);
    expect(repair.previousGeom.coordinates).toHaveLength(2);
    expect(repair.elevationProfile).not.toHaveProperty('geometryGapDetails');
    expect(repair.previousElevationProfile.geometryGapDetails).toHaveLength(1);
  });
});
