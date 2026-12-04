// A GPX file handed to the app, turned into a ride the map can show. It is
// not saved: the rider looks at it first and keeps it with "Save to My Rides".

import type { RecordedRide, StoredRidePoint } from '@/data/ride';
import { MAX_IMPORT_BYTES } from '@/platform/native/protocol';
import type { ImportedFile } from '@/platform/types';
import { parseGpx, type GpxPoint } from './gpx';
import {
  computeBounds,
  computeRideStats,
  haversineDistance,
} from './ride-stats';

/** Slower than this between two points is a stop (the recorder's own
 *  threshold, about 1 mph). */
const MOVING_SPEED_MPS = 0.5;

export type GpxImportResult =
  | { ok: true; ride: RecordedRide; wasThinned: boolean }
  | { ok: false; message: string };

interface ImportOptions {
  now?: number;
  /** Fills in elevations for a track that has none. Defaults to the cached
   *  terrain tiles the ride recorder corrects with; outside them the track
   *  stays flat. */
  fillElevations?: (points: StoredRidePoint[]) => Promise<StoredRidePoint[]>;
}

/** A ride built from an imported GPX, or the message to show instead. */
export async function rideFromImportedFile(
  file: ImportedFile,
  { now = Date.now(), fillElevations = demElevations }: ImportOptions = {},
): Promise<GpxImportResult> {
  const label = `“${file.name}”`;
  if (file.status === 'too-large') {
    const megabytes = Math.round(MAX_IMPORT_BYTES / (1024 * 1024));
    return {
      ok: false,
      message: `${label} is too large to open (the limit is ${megabytes} MB)`,
    };
  }
  if (file.status === 'unreadable' || file.bytes.length > MAX_IMPORT_BYTES) {
    return { ok: false, message: `Could not open ${label}` };
  }

  const text = new TextDecoder('utf-8').decode(file.bytes);
  const parsed = parseGpx(text, { now });
  if (!parsed.ok) {
    return {
      ok: false,
      message:
        parsed.reason === 'not-gpx'
          ? `${label} is not a GPX file`
          : `${label} has no track to show`,
    };
  }

  const { gpx } = parsed;
  let points = gpx.points.map((point) => storedPoint(point, now));
  if (points.every((point) => point.altitude === null)) {
    points = await fillElevations(points).catch(() => points);
  }
  const stats = computeRideStats(points);
  if (stats.elapsedTime > 0) {
    stats.movingTime = movingTimeOf(points);
    stats.avgSpeed =
      stats.movingTime > 0 ? stats.distance / (stats.movingTime / 1000) : 0;
  }
  const bounds = computeBounds(points);
  if (!bounds) return { ok: false, message: `${label} has no track to show` };

  return {
    ok: true,
    wasThinned: gpx.wasThinned,
    ride: {
      id: crypto.randomUUID(),
      name: gpx.name ?? nameFromFile(file.name),
      startTime: points[0].timestamp,
      endTime: points[points.length - 1].timestamp,
      points,
      stats,
      bounds,
    },
  };
}

/** An untimed track (a planned route) gets the import time on every point:
 *  its distance and climbing are real, its duration is zero. */
function storedPoint(point: GpxPoint, now: number): StoredRidePoint {
  const stored: StoredRidePoint = {
    lng: point.lng,
    lat: point.lat,
    altitude: point.altitude,
    timestamp: point.timestamp ?? now,
  };
  if (point.segmentStart) stored.segmentStart = true;
  return stored;
}

/**
 * Time spent moving: every interval between two points that covered ground
 * at walking pace or faster, counted in full. The recorder's own measure
 * caps each interval at 30 s, because a longer one means the phone lost the
 * ride; a GPX logged once a minute is not that, and the cap made such a
 * track look twice as fast.
 */
function movingTimeOf(points: StoredRidePoint[]): number {
  let movingMs = 0;
  for (let i = 1; i < points.length; i++) {
    const point = points[i];
    if (point.segmentStart) continue;
    const previous = points[i - 1];
    const intervalMs = point.timestamp - previous.timestamp;
    if (intervalMs <= 0) continue;
    const meters = haversineDistance(
      previous.lat,
      previous.lng,
      point.lat,
      point.lng,
    );
    if (meters / (intervalMs / 1000) >= MOVING_SPEED_MPS)
      movingMs += intervalMs;
  }
  return movingMs;
}

function nameFromFile(name: string): string {
  const base = name.replace(/\.gpx$/i, '').trim();
  return base || 'Imported track';
}

async function demElevations(
  points: StoredRidePoint[],
): Promise<StoredRidePoint[]> {
  const { correctElevations } = await import('./dem');
  return (await correctElevations(points)).corrected;
}
