/** @vitest-environment jsdom */

import { describe, expect, it, vi } from 'vitest';
import { MAX_IMPORT_BYTES } from '@/platform/native/protocol';
import type { ImportedFile } from '@/platform/types';
import { buildRideGpx, MAX_GPX_POINTS, parseGpx } from './gpx';
import { rideFromImportedFile } from './gpx-import';

const NOW = Date.UTC(2026, 11, 3, 12);

function gpx(body: string, { ns = 'http://www.topografix.com/GPX/1/1' } = {}) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx xmlns="${ns}" version="1.1" creator="test">${body}</gpx>`;
}

function trkpt(lat: number, lon: number, extra = '') {
  return `<trkpt lat="${lat}" lon="${lon}">${extra}</trkpt>`;
}

function file(text: string, name = 'ride.gpx'): ImportedFile {
  return { status: 'ok', name, bytes: new TextEncoder().encode(text) };
}

describe('parseGpx', () => {
  it('reads a timed track with elevations', () => {
    const result = parseGpx(
      gpx(`<metadata><name> Lookout   Loop </name></metadata>
        <trk><trkseg>
          ${trkpt(35.0, -85.3, '<ele>200.5</ele><time>2026-11-01T10:00:00Z</time>')}
          ${trkpt(35.001, -85.301, '<ele>210</ele><time>2026-11-01T10:00:05Z</time>')}
        </trkseg></trk>`),
      { now: NOW },
    );
    expect(result).toEqual({
      ok: true,
      gpx: {
        name: 'Lookout Loop',
        wasThinned: false,
        points: [
          {
            lat: 35,
            lng: -85.3,
            altitude: 200.5,
            timestamp: Date.UTC(2026, 10, 1, 10),
          },
          {
            lat: 35.001,
            lng: -85.301,
            altitude: 210,
            timestamp: Date.UTC(2026, 10, 1, 10, 0, 5),
          },
        ],
      },
    });
  });

  it('round-trips a ride the app exported', () => {
    const points = [
      { lat: 35, lng: -85, altitude: 100, timestamp: NOW - 2000 },
      { lat: 35.01, lng: -85.01, altitude: null, timestamp: NOW - 1000 },
      {
        lat: 35.02,
        lng: -85.02,
        altitude: 120,
        timestamp: NOW,
        segmentStart: true,
      },
    ];
    const result = parseGpx(buildRideGpx({ name: 'Mine', points }), {
      now: NOW,
    });
    expect(result.ok && result.gpx.name).toBe('Mine');
    expect(result.ok && result.gpx.points).toEqual(points);
  });

  it('reads GPX 1.0 and marks later segments', () => {
    const result = parseGpx(
      gpx(
        `<trk><trkseg>${trkpt(1, 1)}${trkpt(1, 2)}</trkseg>
         <trkseg>${trkpt(2, 2)}</trkseg></trk>`,
        { ns: 'http://www.topografix.com/GPX/1/0' },
      ),
    );
    expect(result.ok && result.gpx.points.map((p) => p.segmentStart)).toEqual([
      undefined,
      undefined,
      true,
    ]);
  });

  it('falls back to route points when there is no track', () => {
    const result = parseGpx(
      gpx(
        `<rte><name>Planned</name><rtept lat="1" lon="1"/><rtept lat="1.1" lon="1.1"/></rte>`,
      ),
    );
    expect(result.ok && result.gpx.name).toBe('Planned');
    expect(result.ok && result.gpx.points).toHaveLength(2);
  });

  it('drops points off the globe and ignores impossible values', () => {
    const result = parseGpx(
      gpx(`<trk><trkseg>
        ${trkpt(91, 0)}
        <trkpt lat="abc" lon="0"/>
        <trkpt lon="1"/>
        ${trkpt(0, -181)}
        ${trkpt(1, 1, '<ele>20000</ele><time>1970-01-01T00:00:00Z</time>')}
        ${trkpt(1.1, 1.1, '<ele>NaN</ele><time>not a time</time>')}
      </trkseg></trk>`),
      { now: NOW },
    );
    expect(result.ok && result.gpx.points).toEqual([
      { lat: 1, lng: 1, altitude: null, timestamp: null },
      { lat: 1.1, lng: 1.1, altitude: null, timestamp: null },
    ]);
  });

  it('keeps times only when every point has one and they run forward', () => {
    const missing = parseGpx(
      gpx(
        `<trk><trkseg>${trkpt(1, 1, '<time>2026-01-01T00:00:00Z</time>')}${trkpt(1, 2)}</trkseg></trk>`,
      ),
      { now: NOW },
    );
    const backwards = parseGpx(
      gpx(
        `<trk><trkseg>${trkpt(1, 1, '<time>2026-01-01T00:01:00Z</time>')}${trkpt(1, 2, '<time>2026-01-01T00:00:00Z</time>')}</trkseg></trk>`,
      ),
      { now: NOW },
    );
    const future = parseGpx(
      gpx(
        `<trk><trkseg>${trkpt(1, 1, '<time>2026-01-01T00:00:00Z</time>')}${trkpt(1, 2, '<time>2099-01-01T00:00:00Z</time>')}</trkseg></trk>`,
      ),
      { now: NOW },
    );
    for (const result of [missing, backwards, future]) {
      expect(
        result.ok && result.gpx.points.every((p) => p.timestamp === null),
      ).toBe(true);
    }
  });

  it('thins a long track to the bound, keeping both ends', () => {
    const points = Array.from({ length: 1001 }, (_, i) =>
      trkpt(10 + i / 10_000, 10),
    ).join('');
    const result = parseGpx(gpx(`<trk><trkseg>${points}</trkseg></trk>`), {
      maxPoints: 100,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.gpx.wasThinned).toBe(true);
    expect(result.gpx.points.length).toBeLessThanOrEqual(100);
    expect(result.gpx.points[0].lat).toBe(10);
    expect(result.gpx.points.at(-1)?.lat).toBe(10.1);
  });

  it.each([
    ['one-point segments', 300, 1, 50],
    // Three-point segments: keeping every segment's end would fill the
    // budget three quarters of the way along.
    ['short segments', 333, 3, 500],
    ['a few long segments', 4, 400, 100],
  ])(
    'thins %s across the whole track, within the bound',
    (_label, segmentCount, perSegment, maxPoints) => {
      let n = 0;
      const segments = Array.from({ length: segmentCount }, () => {
        const points = Array.from({ length: perSegment }, () =>
          trkpt(10 + n++ / 100_000, 0),
        ).join('');
        return `<trkseg>${points}</trkseg>`;
      }).join('');
      const result = parseGpx(gpx(`<trk>${segments}</trk>`), { maxPoints });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.gpx.wasThinned).toBe(true);
      expect(result.gpx.points.length).toBeLessThanOrEqual(maxPoints);
      expect(result.gpx.points[0].lat).toBe(10);
      // The last point of the file, not one three quarters of the way in.
      expect(result.gpx.points.at(-1)?.lat).toBe(10 + (n - 1) / 100_000);
    },
  );

  it('keeps the default bound well above a long ride', () => {
    expect(MAX_GPX_POINTS).toBeGreaterThan(10_000);
  });

  it.each([
    ['plain text', 'hello'],
    ['HTML', '<html><body>hi</body></html>'],
    ['broken XML', '<gpx><trk>'],
    ['another XML root', '<kml><Placemark/></kml>'],
    [
      'a document with a DTD',
      `<?xml version="1.0"?><!DOCTYPE gpx [<!ENTITY a "aaaa">]><gpx>${trkpt(1, 1)}</gpx>`,
    ],
  ])('turns away %s', (_label, text) => {
    expect(parseGpx(text)).toEqual({ ok: false, reason: 'not-gpx' });
  });

  it('needs two usable points', () => {
    expect(parseGpx(gpx(`<trk><trkseg>${trkpt(1, 1)}</trkseg></trk>`))).toEqual(
      { ok: false, reason: 'no-track' },
    );
    expect(parseGpx(gpx('<wpt lat="1" lon="1"/>'))).toEqual({
      ok: false,
      reason: 'no-track',
    });
  });
});

describe('rideFromImportedFile', () => {
  const timed = gpx(`<trk><name>Morning</name><trkseg>
    ${trkpt(35, -85, '<ele>100</ele><time>2026-11-01T10:00:00Z</time>')}
    ${trkpt(35.01, -85, '<ele>150</ele><time>2026-11-01T10:10:00Z</time>')}
  </trkseg></trk>`);

  it('builds an unsaved ride from a timed track', async () => {
    const result = await rideFromImportedFile(file(timed), { now: NOW });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const { ride } = result;
    expect(ride.name).toBe('Morning');
    expect(ride.startTime).toBe(Date.UTC(2026, 10, 1, 10));
    expect(ride.endTime).toBe(Date.UTC(2026, 10, 1, 10, 10));
    expect(ride.stats.distance).toBeGreaterThan(1100);
    expect(ride.stats.distance).toBeLessThan(1120);
    expect(ride.stats.elapsedTime).toBe(10 * 60 * 1000);
    expect(ride.bounds).toEqual([-85, 35, -85, 35.01]);
    expect(ride.id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('times a sparsely logged track by its real intervals', async () => {
    // A point a minute, about 600 m apart (10 m/s), then a 5-minute stop.
    const t = (minute: number) =>
      `<time>${new Date(Date.UTC(2026, 10, 1, 10, minute)).toISOString()}</time>`;
    const result = await rideFromImportedFile(
      file(
        gpx(`<trk><trkseg>
          ${trkpt(35, -85, t(0))}
          ${trkpt(35.0054, -85, t(1))}
          ${trkpt(35.0108, -85, t(2))}
          ${trkpt(35.0108, -85, t(7))}
        </trkseg></trk>`),
      ),
      { now: NOW },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const { stats } = result.ride;
    expect(stats.elapsedTime).toBe(7 * 60 * 1000);
    expect(stats.movingTime).toBe(2 * 60 * 1000);
    expect(stats.avgSpeed).toBeGreaterThan(9.9);
    expect(stats.avgSpeed).toBeLessThan(10.1);
  });

  it('gives an untimed route the import time and fills its elevations', async () => {
    const fillElevations = vi.fn(async (points) =>
      points.map((point: { altitude: number | null }, i: number) => ({
        ...point,
        altitude: 100 + i * 50,
      })),
    );
    const result = await rideFromImportedFile(
      file(
        gpx(
          `<trk><trkseg>${trkpt(35, -85)}${trkpt(35.01, -85)}</trkseg></trk>`,
        ),
        'Plan B.GPX',
      ),
      { now: NOW, fillElevations },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(fillElevations).toHaveBeenCalledOnce();
    expect(result.ride.name).toBe('Plan B');
    expect(result.ride.points.every((p) => p.timestamp === NOW)).toBe(true);
    expect(result.ride.stats.elapsedTime).toBe(0);
    expect(result.ride.points.map((p) => p.altitude)).toEqual([100, 150]);
  });

  it('keeps an untimed route flat when no terrain is available', async () => {
    const result = await rideFromImportedFile(
      file(
        gpx(
          `<trk><trkseg>${trkpt(35, -85)}${trkpt(35.01, -85)}</trkseg></trk>`,
        ),
      ),
      { now: NOW, fillElevations: () => Promise.reject(new Error('offline')) },
    );
    expect(result.ok && result.ride.points.map((p) => p.altitude)).toEqual([
      null,
      null,
    ]);
  });

  it.each([
    [{ status: 'too-large', name: 'big.gpx' } as const, 'too large'],
    [{ status: 'unreadable', name: 'gone.gpx' } as const, 'Could not open'],
    [file('<html/>', 'page.gpx'), 'not a GPX file'],
    [file(gpx('<wpt lat="1" lon="1"/>'), 'pin.gpx'), 'no track'],
  ])('explains a file it cannot show (%#)', async (input, message) => {
    const result = await rideFromImportedFile(input, { now: NOW });
    expect(result.ok).toBe(false);
    expect(!result.ok && result.message).toContain(message);
  });

  it('refuses bytes past the bound even if the host sent them', async () => {
    const bytes = new Uint8Array(MAX_IMPORT_BYTES + 1);
    const result = await rideFromImportedFile(
      { status: 'ok', name: 'x.gpx', bytes },
      { now: NOW },
    );
    expect(result.ok).toBe(false);
  });
});
