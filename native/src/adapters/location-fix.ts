// Converting an expo-location reading into the page's PositionFix. Kept apart
// from the adapter (which imports the native module) so it runs under vitest.

import type { PositionFix } from '@bikemap/platform/types';

/** The part of expo-location's LocationObject this conversion reads. */
export interface NativeLocation {
  coords: {
    latitude: number;
    longitude: number;
    altitude: number | null;
    accuracy: number | null;
    altitudeAccuracy: number | null;
    heading: number | null;
    speed: number | null;
  };
  timestamp: number;
}

/** Stands in for an unknown horizontal accuracy: far worse than any
 *  threshold the page applies, so such a fix never counts toward distance. */
export const UNKNOWN_ACCURACY_METERS = 10_000;

/** Native platforms report an unknown speed, heading or accuracy as -1; the
 *  page expects null, as the Web API gives. */
function nullIfUnknown(value: number | null | undefined): number | null {
  return value === null || value === undefined || value < 0 ? null : value;
}

export function toFix(location: NativeLocation): PositionFix {
  const { coords } = location;
  // Each platform has its own way of saying "no altitude", and both still
  // put a number (0) in the field. iOS gives a negative vertical accuracy;
  // Android gives a vertical accuracy of exactly 0, the default it reports
  // for a fix that carries none (a network-sourced one). The page treats a
  // null accuracy as "unknown but usable", so the altitude itself must go:
  // a 0 m sample would otherwise count as elevation.
  const isAltitudeInvalid =
    coords.altitudeAccuracy !== null &&
    coords.altitudeAccuracy !== undefined &&
    coords.altitudeAccuracy <= 0;
  return {
    lng: coords.longitude,
    lat: coords.latitude,
    // Unknown horizontal accuracy must not read as a perfect fix: the
    // recorder only filters fixes it knows to be poor. iOS says unknown
    // with a negative value; Android with 0, which expo-location passes on
    // for a fix that has no accuracy (no real fix is exactly 0 m). Finite,
    // because the bridge is JSON and Infinity would arrive as null.
    accuracy:
      coords.accuracy !== null &&
      coords.accuracy !== undefined &&
      coords.accuracy > 0
        ? coords.accuracy
        : UNKNOWN_ACCURACY_METERS,
    altitude: isAltitudeInvalid ? null : (coords.altitude ?? null),
    altitudeAccuracy: isAltitudeInvalid
      ? null
      : nullIfUnknown(coords.altitudeAccuracy),
    speed: nullIfUnknown(coords.speed),
    heading: nullIfUnknown(coords.heading),
    timestamp: location.timestamp,
  };
}
