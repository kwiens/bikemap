// Full point — used during recording (not persisted)
export interface RidePoint {
  lng: number;
  lat: number;
  altitude: number | null; // meters, from coords.altitude
  accuracy: number; // meters, from coords.accuracy
  speed: number | null; // m/s, from coords.speed
  timestamp: number; // Unix ms
  segmentStart?: boolean; // true when this point follows a pause/recovery gap
}

// The saved shapes are part of the platform contract: the native app stores
// them too.
export type {
  RecordedRide,
  RideStats,
  RideSummary,
  StoredRidePoint,
} from '@/platform/types';

export function splitRideSegments<T extends { segmentStart?: boolean }>(
  points: T[],
): T[][] {
  const segments: T[][] = [];

  for (const point of points) {
    if (segments.length === 0 || point.segmentStart) {
      segments.push([]);
    }
    segments[segments.length - 1].push(point);
  }

  return segments;
}

export function generateRideName(startTime: number): string {
  const d = new Date(startTime);
  const date = d.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
  const time = d.toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit',
  });
  return `Ride on ${date} at ${time}`;
}
