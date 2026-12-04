import type * as GeoJSON from 'geojson';
import { describe, it, expect } from 'vitest';
import { buildGpx, buildProfileGpx, buildRideGpx, type GpxRoute } from './gpx';

function lineStringFeature(
  coords: [number, number][],
): GeoJSON.Feature<GeoJSON.LineString> {
  return {
    type: 'Feature',
    properties: {},
    geometry: { type: 'LineString', coordinates: coords },
  };
}

function multiLineStringFeature(
  lines: [number, number][][],
): GeoJSON.Feature<GeoJSON.MultiLineString> {
  return {
    type: 'Feature',
    properties: {},
    geometry: { type: 'MultiLineString', coordinates: lines },
  };
}

describe('buildGpx', () => {
  it('returns null for empty routes array', () => {
    expect(buildGpx([])).toBeNull();
  });

  it('returns null when route has no LineString/MultiLineString features', () => {
    const route: GpxRoute = {
      name: 'Test',
      description: 'Desc',
      features: [
        {
          type: 'Feature',
          properties: {},
          geometry: { type: 'Point', coordinates: [-85, 35] },
        },
      ],
    };
    expect(buildGpx([route])).toBeNull();
  });

  it('generates valid GPX for a single route with LineString', () => {
    const route: GpxRoute = {
      name: 'River Loop',
      description: 'A scenic loop',
      features: [
        lineStringFeature([
          [-85.3, 35.0],
          [-85.31, 35.01],
          [-85.32, 35.02],
        ]),
      ],
    };
    const gpx = buildGpx([route]);
    expect(gpx).not.toBeNull();
    expect(gpx).toContain('<?xml version="1.0"');
    expect(gpx).toContain('<gpx xmlns=');
    expect(gpx).toContain('<name>River Loop</name>');
    expect(gpx).toContain('<desc>A scenic loop</desc>');
    expect(gpx).toContain('<trk>');
    expect(gpx).toContain('<trkseg>');
    expect(gpx).toContain('lat="35" lon="-85.3"');
    expect(gpx).toContain('lat="35.01" lon="-85.31"');
  });

  it('generates multiple trkseg for MultiLineString', () => {
    const route: GpxRoute = {
      name: 'Multi',
      description: 'Multi segment',
      features: [
        multiLineStringFeature([
          [
            [-85.3, 35.0],
            [-85.31, 35.01],
          ],
          [
            [-85.32, 35.02],
            [-85.33, 35.03],
          ],
        ]),
      ],
    };
    const gpx = buildGpx([route]) as string;
    const segments = gpx.match(/<trkseg>/g);
    expect(segments).toHaveLength(2);
  });

  it('generates multiple trk for multiple routes', () => {
    const routes: GpxRoute[] = [
      {
        name: 'Route A',
        description: 'First',
        features: [
          lineStringFeature([
            [-85.3, 35.0],
            [-85.31, 35.01],
          ]),
        ],
      },
      {
        name: 'Route B',
        description: 'Second',
        features: [
          lineStringFeature([
            [-85.4, 35.1],
            [-85.41, 35.11],
          ]),
        ],
      },
    ];
    const gpx = buildGpx(routes) as string;
    const tracks = gpx.match(/<trk>/g);
    expect(tracks).toHaveLength(2);
    expect(gpx).toContain('<name>Chattanooga Bike Routes</name>');
  });

  it('uses route name as metadata for single route', () => {
    const route: GpxRoute = {
      name: 'Solo Route',
      description: 'Only one',
      features: [
        lineStringFeature([
          [-85.3, 35.0],
          [-85.31, 35.01],
        ]),
      ],
    };
    const gpx = buildGpx([route]) as string;
    // Metadata name should be the route name, not the multi-route default
    const metadataMatch = gpx.match(/<metadata>\s*<name>(.*?)<\/name>/s);
    expect(metadataMatch?.[1]).toBe('Solo Route');
  });

  it('escapes XML special characters in route names', () => {
    const route: GpxRoute = {
      name: 'Trail & <Loop> "Test"',
      description: "It's a test",
      features: [
        lineStringFeature([
          [-85.3, 35.0],
          [-85.31, 35.01],
        ]),
      ],
    };
    const gpx = buildGpx([route]) as string;
    expect(gpx).toContain('&amp;');
    expect(gpx).toContain('&lt;Loop&gt;');
    expect(gpx).toContain('&quot;Test&quot;');
    expect(gpx).toContain('&apos;s a test');
  });
});

describe('buildRideGpx', () => {
  it('writes segment breaks as separate GPX track segments', () => {
    const gpx = buildRideGpx({
      name: 'Paused Ride',
      points: [
        { lng: -85.3, lat: 35, altitude: 200, timestamp: 1000 },
        { lng: -85.3, lat: 35.001, altitude: 201, timestamp: 2000 },
        {
          lng: -121.3,
          lat: 44,
          altitude: 500,
          timestamp: 3000,
          segmentStart: true,
        },
        { lng: -121.3, lat: 44.001, altitude: 501, timestamp: 4000 },
      ],
    });

    expect(gpx.match(/<trkseg>/g)).toHaveLength(2);
    expect(gpx.match(/<\/trkseg>/g)).toHaveLength(2);
  });

  it('leaves out times an untimed route never had', () => {
    const gpx = buildRideGpx({
      name: 'Planned',
      includeTimes: false,
      points: [
        { lng: -85.3, lat: 35, altitude: 200, timestamp: 1000 },
        { lng: -85.3, lat: 35.001, altitude: null, timestamp: 1000 },
      ],
    });
    expect(gpx).not.toContain('<time>');
    expect(gpx).toContain('<ele>200.0</ele>');
    expect(gpx).toContain('<trkpt lat="35.001" lon="-85.3"/>');
  });
});

describe('buildProfileGpx', () => {
  it('writes disconnected profile parts as separate track segments', () => {
    const gpx = buildProfileGpx(
      'Split Trail',
      [
        [0, 500, -85.3, 35],
        [100, 510, -85.3, 35.001],
        [100, 900, -84.3, 34],
        [200, 910, -84.3, 34.001],
      ],
      [
        {
          feet: 1000,
          from: [-85.3, 35.001],
          to: [-84.3, 34],
        },
      ],
    );

    expect(gpx.match(/<trkseg>/g)).toHaveLength(2);
    expect(gpx.match(/<\/trkseg>/g)).toHaveLength(2);
  });
});
