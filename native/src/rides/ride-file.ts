// How one saved ride is written to disk.
//
// Nearly all of a ride is its track, and as plain JSON every point is an
// object of full-precision doubles (`{"lng":-85.30912345678901,…}`, about
// 107 bytes). Here the track is a flat list of small integers instead: each
// point's change from the one before, in fixed units. A point then costs
// about 16 bytes, which keeps a rider's rides, and so Android's cloud backup
// of the app, under the 25 MB it allows for far longer (about 450 hours of
// riding at one fix a second, against 70).
//
// The units are below anything the data can mean: 1e-7 degrees (about 1 cm)
// for position, 1 cm for altitude, 1 ms for time. Deltas are taken between
// rounded values, so rounding never accumulates along a track, and encoding
// a decoded ride again gives the same file.

import { parseRide } from '@bikemap/platform/native/protocol';
import type { RecordedRide, StoredRidePoint } from '@bikemap/platform/types';

export const RIDE_FILE_FORMAT = 'bikemap-ride/2';

const DEGREE_UNITS = 1e7;
const ALTITUDE_UNITS = 100;
/** Values per point in `track.deltas`: lng, lat, altitude, time. */
const STRIDE = 4;

interface RideFile {
  format: typeof RIDE_FILE_FORMAT;
  /** Everything but the points, as the page sent it. */
  ride: Omit<RecordedRide, 'points'>;
  track: {
    /**
     * Per point, the change from the previous point in the units above.
     * The first point's change is from zero. A null altitude is written as
     * null; the next altitude's change is from the last one that was not.
     */
    deltas: (number | null)[];
    /** Indices of points that start a new segment. */
    segmentStarts: number[];
  };
}

export function encodeRideFile(ride: RecordedRide): string {
  const { points } = ride;
  const deltas: (number | null)[] = [];
  const segmentStarts: number[] = [];
  let lng = 0;
  let lat = 0;
  let altitude = 0;
  let time = 0;
  // Bounded by the ride's points (at most MAX_RIDE_POINTS).
  points.forEach((point, index) => {
    const nextLng = Math.round(point.lng * DEGREE_UNITS);
    const nextLat = Math.round(point.lat * DEGREE_UNITS);
    const nextTime = Math.round(point.timestamp);
    deltas.push(nextLng - lng, nextLat - lat);
    if (point.altitude === null) {
      deltas.push(null);
    } else {
      const nextAltitude = Math.round(point.altitude * ALTITUDE_UNITS);
      deltas.push(nextAltitude - altitude);
      altitude = nextAltitude;
    }
    deltas.push(nextTime - time);
    lng = nextLng;
    lat = nextLat;
    time = nextTime;
    if (point.segmentStart) segmentStarts.push(index);
  });
  const file: RideFile = {
    format: RIDE_FILE_FORMAT,
    // Keys in a fixed order, so writing a decoded ride again (a rename)
    // gives the same file whatever order the page's object had.
    ride: {
      id: ride.id,
      name: ride.name,
      startTime: ride.startTime,
      endTime: ride.endTime,
      stats: sortedKeys(ride.stats),
      bounds: ride.bounds,
    },
    track: { deltas, segmentStarts },
  };
  return JSON.stringify(file);
}

/**
 * A ride from a file's text: this format, or the plain ride JSON the first
 * builds wrote. Null when the text is not a valid ride either way.
 */
export function decodeRideFile(text: string): RecordedRide | null {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(data)) return null;
  if (data.format === undefined) return parseRide(data);
  if (data.format !== RIDE_FILE_FORMAT) return null;

  const { ride, track } = data;
  if (!isRecord(ride) || !isRecord(track)) return null;
  const { deltas, segmentStarts } = track;
  if (
    !Array.isArray(deltas) ||
    deltas.length % STRIDE !== 0 ||
    !Array.isArray(segmentStarts)
  ) {
    return null;
  }
  const starts = new Set(segmentStarts);

  const points: StoredRidePoint[] = [];
  let lng = 0;
  let lat = 0;
  let altitude = 0;
  let time = 0;
  // Bounded by the file's length; parseRide then caps the point count.
  for (let i = 0; i < deltas.length; i += STRIDE) {
    const dLng: unknown = deltas[i];
    const dLat: unknown = deltas[i + 1];
    const dAltitude: unknown = deltas[i + 2];
    const dTime: unknown = deltas[i + 3];
    if (
      !Number.isSafeInteger(dLng) ||
      !Number.isSafeInteger(dLat) ||
      !Number.isSafeInteger(dTime) ||
      (dAltitude !== null && !Number.isSafeInteger(dAltitude))
    ) {
      return null;
    }
    lng += dLng as number;
    lat += dLat as number;
    time += dTime as number;
    let pointAltitude: number | null = null;
    if (dAltitude !== null) {
      altitude += dAltitude as number;
      pointAltitude = altitude / ALTITUDE_UNITS;
    }
    const point: StoredRidePoint = {
      lng: lng / DEGREE_UNITS,
      lat: lat / DEGREE_UNITS,
      altitude: pointAltitude,
      timestamp: time,
    };
    if (starts.has(points.length)) point.segmentStart = true;
    points.push(point);
  }
  // The same validation as a ride arriving from the page.
  return parseRide({ ...ride, points });
}

function sortedKeys<T extends object>(value: T): T {
  return Object.fromEntries(
    Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)),
  ) as T;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
