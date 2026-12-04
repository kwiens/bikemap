import { readFileSync } from 'node:fs';
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import {
  elevationProfileBreaks,
  layoutElevationChart,
} from '@/utils/elevation-profile';
import { buildProfileGpx } from '@/utils/gpx';
import { measureParts } from './measure';
import { clearTileCache } from './terrain';
import { M_TO_FT } from './units';

// sharp is a native decoder for PNG bytes; the fixtures below are already raw
// RGB, so the decode is a pass-through here.
vi.mock('sharp', () => ({
  default: (buffer: Buffer) => ({
    raw: () => ({
      toBuffer: async () => ({
        data: buffer,
        info: { channels: 3, width: TILE_SIZE, height: TILE_SIZE },
      }),
    }),
  }),
}));

const TILE_SIZE = 256;
const TERRAIN_ZOOM = 14;
const TOKEN = 'test-token';
const FEET_PER_MILE = 5280;
const realFetch = globalThis.fetch;

const LOW_M = 100;
const HIGH_M = 900;

/**
 * The synthetic DEM: everything west of this tile column sits at {@link LOW_M},
 * everything east of it at {@link HIGH_M}. Two parts placed either side of it
 * are each on flat ground, so any gain or loss in the result came from walking
 * the ground between them.
 */
function tileX(lng: number): number {
  return Math.floor(((lng + 180) / 360) * 2 ** TERRAIN_ZOOM);
}
const DIVIDE_X = tileX(-121.0);

/** A tile of uniform altitude, encoded the way Terrain-RGB encodes it. */
function tileBuffer(altitudeMeters: number): Buffer {
  const value = Math.round((altitudeMeters + 10000) / 0.1);
  const buffer = Buffer.alloc(TILE_SIZE * TILE_SIZE * 3);
  for (let pixel = 0; pixel < TILE_SIZE * TILE_SIZE; pixel++) {
    buffer[pixel * 3] = (value >> 16) & 0xff;
    buffer[pixel * 3 + 1] = (value >> 8) & 0xff;
    buffer[pixel * 3 + 2] = value & 0xff;
  }
  return buffer;
}

function stubTerrain() {
  const stub = vi.fn(async (url: string) => {
    const [, x] = /terrain-rgb\/\d+\/(\d+)\/(\d+)/.exec(url) ?? [];
    const altitude = Number(x) < DIVIDE_X ? LOW_M : HIGH_M;
    return {
      arrayBuffer: async () => tileBuffer(altitude),
      ok: true,
      status: 200,
    } as unknown as Response;
  });
  globalThis.fetch = stub as unknown as typeof fetch;
  return stub;
}

// Two ~800 m pieces of one trail, 80 km apart, each on its own flat plateau.
const WEST: [number, number][] = [
  [-121.4, 44.0],
  [-121.39, 44.0],
];
const EAST: [number, number][] = [
  [-120.5, 44.9],
  [-120.49, 44.9],
];
const SHORT: [number, number][] = [
  [-121.4, 44.0],
  [-121.3999, 44.0],
];

beforeEach(() => {
  clearTileCache();
  stubTerrain();
});

afterEach(() => {
  globalThis.fetch = realFetch;
  vi.restoreAllMocks();
});

describe('measureParts', () => {
  it('does not climb the ground between disconnected parts', async () => {
    const measured = await measureParts([WEST, EAST], 'Split Trail', {
      mapboxToken: TOKEN,
    });

    // Each part is flat; the 800 m rise between the plateaus is not the trail's.
    expect(measured.elevationGain).toBe(0);
    expect(measured.elevationLoss).toBe(0);
    expect(measured.elevationMin).toBe(Math.round(LOW_M * M_TO_FT));
    expect(measured.elevationMax).toBe(Math.round(HIGH_M * M_TO_FT));
    expect(measured.warnings).toEqual([]);
  });

  it('reports a profile distance that matches the stored distance', async () => {
    const measured = await measureParts([WEST, EAST], 'Split Trail', {
      mapboxToken: TOKEN,
    });

    const profile = measured.profile;
    expect(profile).not.toBeNull();
    if (!profile) {
      return;
    }

    // The pane's headline and the sidebar's number are the same measurement.
    // `distance` is stored rounded to hundredths of a mile, so agreement is
    // asserted at that resolution.
    expect(profile.distance / FEET_PER_MILE).toBeCloseTo(measured.distance, 1);

    // ...and so is the axis the chart is drawn on: the ~80 km hop between the
    // parts appears nowhere in it.
    const last = profile.profile[profile.profile.length - 1][0];
    expect(Math.abs(last - profile.distance)).toBeLessThan(5);
    const steps = profile.profile
      .slice(1)
      .map((point, index) => point[0] - profile.profile[index][0]);
    expect(Math.max(...steps)).toBeLessThan(500);
    expect(Math.min(...steps)).toBeGreaterThanOrEqual(0);
  });

  it('measures a single continuous part against its own length', async () => {
    const measured = await measureParts([WEST], 'Whole Trail', {
      mapboxToken: TOKEN,
    });

    expect(measured.distance).toBeGreaterThan(0);
    expect(measured.elevationGain).toBe(0);
    expect((measured.profile?.distance ?? 0) / FEET_PER_MILE).toBeCloseTo(
      measured.distance,
      1,
    );
  });

  it('keeps a short disconnected part and its break in the profile', async () => {
    const measured = await measureParts([SHORT, EAST], 'Split Trail', {
      mapboxToken: TOKEN,
    });
    const coordinates = new Set(
      measured.profile?.profile.map(([, , lng, lat]) => `${lng},${lat}`),
    );

    expect(measured.profile).not.toBeNull();
    expect(measured.profile?.geometryGapDetails).toHaveLength(1);
    expect(coordinates.has(`${SHORT[0][0]},${SHORT[0][1]}`)).toBe(true);
    expect(coordinates.has(`${SHORT[1][0]},${SHORT[1][1]}`)).toBe(true);
  });

  it('walks parts in order even when they are stored out of order', async () => {
    // westTail continues WEST; stored first, it would put a ~800 m backward
    // jump at the start of the chart.
    const westTail: [number, number][] = [
      [-121.39, 44.0],
      [-121.38, 44.0],
    ];
    const measured = await measureParts([westTail, WEST], 'Split Trail', {
      mapboxToken: TOKEN,
    });
    const profile = measured.profile?.profile ?? [];

    expect(profile[0].slice(2)).toEqual(WEST[0]);
    expect(profile[profile.length - 1].slice(2)).toEqual(westTail[1]);
    expect(measured.profile?.geometryGapDetails).toBeUndefined();
    expect(measured.gaps).toEqual([]);
    expect(profile.filter((point) => point[2] === WEST[1][0])).toHaveLength(1);
  });

  it('warns rather than storing a flat line when no terrain can be read', async () => {
    globalThis.fetch = vi.fn(
      async () => ({ ok: false, status: 404 }) as unknown as Response,
    ) as unknown as typeof fetch;

    const measured = await measureParts([WEST], 'Whole Trail', {
      mapboxToken: TOKEN,
    });

    expect(measured.profile).toBeNull();
    expect(measured.elevationGain).toBeNull();
    expect(measured.distance).toBeGreaterThan(0);
    expect(measured.warnings.join(' ')).toMatch(/no elevation data/i);
  });
});

describe('Chattanooga elevation regressions', () => {
  const collection = JSON.parse(
    readFileSync('public/data/chattanooga/trails.geojson', 'utf8'),
  ) as {
    features: {
      geometry: { coordinates: [number, number][][] };
      properties: { Trail: string };
    }[];
  };

  it.each([
    {
      name: 'BLUE Trail',
      branches: 0,
      gaps: [3165, 4588, 4828, 10846],
      sections: 5,
    },
    { name: 'ADA Accessible Trail', branches: 0, gaps: [243], sections: 2 },
    // A three-way junction is walked along its longest route; the shorter arm
    // is a branch rather than a 0 ft break in the chart.
    {
      name: 'Crabtree Farm Trail Connection',
      branches: 1,
      gaps: [285],
      sections: 2,
    },
    // The main line starts partway along a short ramp crossing it.
    { name: 'Brainard Levee Trail', branches: 1, gaps: undefined, sections: 1 },
    // A spur leaves the middle of the greenway, 1,851 ft along.
    {
      name: 'Mouse Creek Greenway Phase 3',
      branches: 1,
      gaps: [37],
      sections: 2,
    },
  ])(
    'measures $name as $sections continuous sections',
    async ({ name, branches, gaps, sections }) => {
      const feature = collection.features.find(
        ({ properties }) => properties.Trail === name,
      );
      assert(feature);
      const parts = feature.geometry.coordinates;
      const measured = await measureParts(parts, name, { mapboxToken: TOKEN });
      const profile = measured.profile;
      assert(profile);
      const { profile: points, geometryGapDetails } = profile;

      const breaks = elevationProfileBreaks(points, geometryGapDetails);
      expect(
        geometryGapDetails?.map(({ feet }) => feet).sort((a, b) => a - b),
      ).toEqual(gaps);
      expect(breaks.size).toBe(sections - 1);
      for (const index of breaks.keys()) {
        expect(points[index][0]).toBe(points[index - 1][0]);
      }
      // The chart ends where the charted line does; the headline distance
      // also counts the branches left off it.
      const branchFeet = (profile.branches ?? []).reduce(
        (sum, branch) => sum + (branch.at(-1)?.[0] ?? 0),
        0,
      );
      expect((points.at(-1)?.[0] ?? 0) + branchFeet).toBeCloseTo(
        profile.distance,
        4,
      );
      expect(measured.elevationGain).toBe(0);
      expect(measured.elevationLoss).toBe(0);

      const chart = layoutElevationChart(points, 320, geometryGapDetails);
      expect(chart.ranges).toHaveLength(sections);
      expect(chart.breaks.every(({ left, right }) => right > left)).toBe(true);
      expect(profile.branches?.length ?? 0).toBe(branches);
      expect(
        buildProfileGpx(
          name,
          points,
          geometryGapDetails,
          profile.branches,
        ).match(/<trkseg>/g),
      ).toHaveLength(sections + branches);

      if (name === 'ADA Accessible Trail') {
        const [start, end] = chart.ranges.reduce((longest, range) =>
          range[1] - range[0] > longest[1] - longest[0] ? range : longest,
        );
        expect(points[start].slice(2)).toEqual(points[end - 1].slice(2));
        expect(
          points
            .slice(start, end)
            .filter(
              (point) =>
                point[2] === parts[0][0][0] && point[3] === parts[0][0][1],
            ),
        ).toHaveLength(1);
      }
      if (name === 'Crabtree Farm Trail Connection') {
        const stubEnd = [-85.3071117, 35.0101208];
        expect(
          points.some(
            ([, , lng, lat]) => lng === stubEnd[0] && lat === stubEnd[1],
          ),
        ).toBe(false);
      }
    },
  );
});
