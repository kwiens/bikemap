import type { RecordedRide, StoredRidePoint } from '@bikemap/platform/types';
import { describe, expect, it } from 'vitest';
import { RIDE_FILE_FORMAT, decodeRideFile, encodeRideFile } from './ride-file';

/** An hour at one fix a second, wandering like a bike does, with GPS-grade
 *  noise in every digit. Deterministic, so sizes are stable. */
function realisticRide(pointCount = 3600): RecordedRide {
  let seed = 42;
  const random = () => {
    seed = (seed * 1103515245 + 12345) % 2 ** 31;
    return seed / 2 ** 31;
  };
  const points: StoredRidePoint[] = [];
  let lng = -85.309123456789;
  let lat = 35.045123456789;
  let altitude = 201.2345678;
  let timestamp = 1_764_800_000_123;
  for (let i = 0; i < pointCount; i += 1) {
    lng += (random() - 0.4) * 6e-5;
    lat += (random() - 0.45) * 5e-5;
    altitude += (random() - 0.5) * 0.8;
    timestamp += 1000 + Math.round((random() - 0.5) * 40);
    const point: StoredRidePoint = { lng, lat, altitude, timestamp };
    if (i === 1200) point.segmentStart = true;
    points.push(point);
  }
  return {
    id: '0b3a2f6e-6c1d-4a3e-9f0a-2b8c7d6e5f41',
    name: 'Ride on Dec 3, 2026 at 7:15 AM',
    startTime: points[0].timestamp,
    endTime: points[points.length - 1].timestamp,
    points,
    stats: {
      distance: 18_234.56789,
      elapsedTime: 3_600_000,
      movingTime: 3_400_000,
      avgSpeed: 5.3631,
      maxSpeed: 11.2,
      elevationGain: 123.456,
      elevationLoss: 98.7654,
      elevationMin: 190.12,
      elevationMax: 260.98,
    },
    bounds: [-85.4, 35.0, -85.2, 35.1],
  };
}

describe('ride file', () => {
  it('keeps every point to within a centimetre and a millisecond', () => {
    const ride = realisticRide();
    const decoded = decodeRideFile(encodeRideFile(ride))!;
    expect(decoded).not.toBeNull();
    const { points, ...rest } = decoded;
    const { points: original, ...originalRest } = ride;
    expect(rest).toEqual(originalRest);
    expect(points).toHaveLength(original.length);
    points.forEach((point, i) => {
      expect(Math.abs(point.lng - original[i].lng)).toBeLessThanOrEqual(5e-8);
      expect(Math.abs(point.lat - original[i].lat)).toBeLessThanOrEqual(5e-8);
      expect(
        Math.abs(point.altitude! - original[i].altitude!),
      ).toBeLessThanOrEqual(0.005);
      expect(point.timestamp).toBe(original[i].timestamp);
      expect(point.segmentStart).toBe(original[i].segmentStart);
    });
  });

  it('does not drift along a long track', () => {
    const ride = realisticRide(50_000);
    const last = decodeRideFile(encodeRideFile(ride))!.points.at(-1)!;
    const original = ride.points.at(-1)!;
    expect(Math.abs(last.lng - original.lng)).toBeLessThanOrEqual(5e-8);
    expect(Math.abs(last.altitude! - original.altitude!)).toBeLessThanOrEqual(
      0.005,
    );
  });

  it('gives the same file when a decoded ride is written again', () => {
    const once = encodeRideFile(realisticRide());
    expect(encodeRideFile(decodeRideFile(once)!)).toBe(once);
  });

  it('is under a fifth of the plain JSON', () => {
    const ride = realisticRide();
    const plain = JSON.stringify(ride).length;
    const compact = encodeRideFile(ride).length;
    // About 107 bytes a point as plain JSON, about 16 here.
    expect(compact / plain).toBeLessThan(0.2);
    expect(compact / ride.points.length).toBeLessThan(20);
  });

  it('keeps missing altitudes, measuring the next one from the last known', () => {
    const ride = realisticRide(5);
    ride.points[0].altitude = null;
    ride.points[2].altitude = null;
    ride.points[3].altitude = null;
    const points = decodeRideFile(encodeRideFile(ride))!.points;
    expect(points.map((p) => p.altitude === null)).toEqual([
      true,
      false,
      true,
      true,
      false,
    ]);
    expect(
      Math.abs(points[4].altitude! - ride.points[4].altitude!),
    ).toBeLessThanOrEqual(0.005);
  });

  it('keeps an empty track', () => {
    const ride = { ...realisticRide(1), points: [] };
    expect(decodeRideFile(encodeRideFile(ride))).toEqual(ride);
  });

  it('reads the plain ride JSON the first builds wrote', () => {
    const ride = realisticRide(3);
    expect(decodeRideFile(JSON.stringify(ride))).toEqual(ride);
  });

  it('refuses anything malformed', () => {
    const file = JSON.parse(encodeRideFile(realisticRide(3)));
    const variant = (change: (copy: typeof file) => void) => {
      const copy = structuredClone(file);
      change(copy);
      return JSON.stringify(copy);
    };
    expect(decodeRideFile('not json')).toBeNull();
    expect(decodeRideFile('[]')).toBeNull();
    expect(
      decodeRideFile(variant((c) => (c.format = 'bikemap-ride/9'))),
    ).toBeNull();
    expect(decodeRideFile(variant((c) => c.track.deltas.pop()))).toBeNull();
    expect(
      decodeRideFile(variant((c) => (c.track.deltas[0] = 1.5))),
    ).toBeNull();
    expect(
      decodeRideFile(variant((c) => (c.track.deltas[1] = null))),
    ).toBeNull();
    expect(
      decodeRideFile(variant((c) => (c.track.deltas[0] = 2e10))),
    ).toBeNull(); // off the globe
    expect(decodeRideFile(variant((c) => delete c.ride.stats))).toBeNull();
    expect(decodeRideFile(variant((c) => (c.track = null)))).toBeNull();
  });

  it('names its format', () => {
    expect(JSON.parse(encodeRideFile(realisticRide(1))).format).toBe(
      RIDE_FILE_FORMAT,
    );
  });
});
