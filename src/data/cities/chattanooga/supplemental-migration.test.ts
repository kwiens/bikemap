import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import migrationTrails from '@/migrations/data/20260919_223908_chattanooga_supplemental_trails.json';
import { mountainBikeTrails } from '@/data/mountain-bike-trails.data';
import measurementsJson from './trail-measurements.json';

interface SupplementalFeature {
  geometry: unknown;
  properties: {
    source: string;
    supplementalMode?: 'connect';
    Trail: string;
  };
}

interface SupplementalCollection {
  features: SupplementalFeature[];
}

const supplementalCollection = JSON.parse(
  readFileSync(
    path.join(
      process.cwd(),
      'public/data/chattanooga/trails-supplemental.geojson',
    ),
    'utf8',
  ),
) as SupplementalCollection;

const measurements = measurementsJson as Record<
  string,
  {
    defaultBounds: number[];
    distance: number;
    elevationGain: number;
    elevationLoss: number;
    elevationMax: number;
    elevationMin: number;
  }
>;

describe('Chattanooga supplemental trail data migration', () => {
  // The migration is immutable, but measurements are not: they are re-derived
  // whenever the measuring code changes, and an existing database catches up
  // through `pnpm backfill:elevation -- --force`. So it must agree with the
  // prepared import on what it imported — the line, bounds and identity — not
  // on the numbers measured from it.
  it('keeps its immutable backfill in sync with the prepared import geometry', () => {
    const migrationByName = new Map(
      migrationTrails.map((trail) => [trail.trailName, trail]),
    );
    const standaloneFeatures = supplementalCollection.features.filter(
      (feature) => feature.properties.supplementalMode !== 'connect',
    );

    expect(migrationTrails).toHaveLength(6);
    expect(migrationByName.size).toBe(migrationTrails.length);
    expect(standaloneFeatures).toHaveLength(migrationTrails.length);

    for (const feature of standaloneFeatures) {
      const trailName = feature.properties.Trail;
      const migrationTrail = migrationByName.get(trailName);
      const measurement = measurements[trailName];
      const previousTrail = mountainBikeTrails.find(
        (trail) => trail.trailName === trailName,
      );
      const profile = JSON.parse(
        readFileSync(
          path.join(process.cwd(), feature.properties.source),
          'utf8',
        ),
      ) as unknown;

      expect(migrationTrail).toBeDefined();
      expect(profile).toBeTruthy();
      expect(measurement).toBeDefined();
      expect(previousTrail).toBeDefined();
      expect(migrationTrail).toEqual(
        expect.objectContaining({
          bounds: measurement.defaultBounds,
          geom: feature.geometry,
          previousBounds: previousTrail?.defaultBounds,
          previousDistance: previousTrail?.distance,
          trailName,
        }),
      );
    }
  });
});
