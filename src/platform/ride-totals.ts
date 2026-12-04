// The rules that turn GPS fixes into a ride's distance and riding time,
// shared by the page and the Expo app. The page applies them to every fix in
// `useRideRecording`; the app folds the fixes it records in the background
// into `RideTotals` (`addFix`) to show time and distance on the lock screen
// while the page is asleep. Both must show the rider the same numbers.
//
// Here, in `src/platform/`, because it is the one web-app directory the Expo
// build receives (`/.easignore`, the `@bikemap/platform` alias). Pure, no
// imports beyond the platform types.
//
// `useRideRecording` takes the constants and the distance formula from this
// file but keeps its own step-by-step version of the rules, interleaved with
// drawing, elevation and checkpoints. `useRideRecording.parity.test.ts` runs
// the same fixes through both and must agree.

import type { PositionFix, RecordingPause } from './types';

/** Distance counts only between fixes better than this. */
export const MAX_ACCURACY_METERS = 30;
/** A longer silence between fixes starts a new segment, whose first step
 *  adds no distance: the app was likely in the background. */
export const SEGMENT_GAP_MS = 15_000;
/** Slower than this counts as stopped (~1.1 mph). */
export const AUTO_PAUSE_SPEED_MPS = 0.5;
/** Stopped fixes in a row before the ride auto-pauses. */
export const AUTO_PAUSE_FIX_COUNT = 3;
export const METERS_PER_MILE = 1609.344;

interface TrackPoint {
  lat: number;
  lng: number;
  accuracy: number;
  timestamp: number;
}

export interface RideTotals {
  /** The newest journal sequence number folded in. */
  throughSeq: number;
  distanceMeters: number;
  /** Auto-pauses that have ended, in ms. Manual pauses are the journal's. */
  autoPausedMs: number;
  /** When the auto-pause in progress began, or null while moving. */
  autoPauseStartedAt: number | null;
  /** Consecutive stopped fixes, towards an auto-pause. */
  stoppedFixCount: number;
  /** The newest fix that joined the track. */
  lastPoint: TrackPoint | null;
  /** The newest fix seen at all, kept or not. */
  lastFixAt: number | null;
  /** The next point starts a new segment (after any pause). */
  isSegmentBreak: boolean;
}

export const EMPTY_TOTALS: RideTotals = {
  throughSeq: 0,
  distanceMeters: 0,
  autoPausedMs: 0,
  autoPauseStartedAt: null,
  stoppedFixCount: 0,
  lastPoint: null,
  lastFixAt: null,
  isSegmentBreak: false,
};

export type RideProgressStatus = 'moving' | 'auto-paused' | 'paused';

export interface RideProgress {
  status: RideProgressStatus;
  /** Riding time: wall time since the start, less every pause. */
  elapsedMs: number;
  distanceMeters: number;
}

/**
 * Fold one stored fix into the totals. `pauses` are the journal's manual
 * pauses; the journal has already dropped fixes taken inside one.
 */
export function addFix(
  totals: RideTotals,
  seq: number,
  fix: PositionFix,
  pauses: readonly RecordingPause[],
): RideTotals {
  if (seq <= totals.throughSeq) return totals;
  const next: RideTotals = { ...totals, throughSeq: seq };

  // A manual pause since the last fix. The page ends an auto-pause when the
  // rider pauses by hand (the manual pause takes it over) and breaks the
  // track on resume, because the rider may have moved meanwhile.
  const manualPauseAt = firstPauseBetween(
    pauses,
    totals.lastFixAt,
    fix.timestamp,
  );
  if (manualPauseAt !== null) {
    if (next.autoPauseStartedAt !== null) {
      next.autoPausedMs += Math.max(0, manualPauseAt - next.autoPauseStartedAt);
      next.autoPauseStartedAt = null;
    }
    next.stoppedFixCount = 0;
    next.isSegmentBreak = true;
  }
  next.lastFixAt = fix.timestamp;

  const isStopped = fix.speed !== null && fix.speed < AUTO_PAUSE_SPEED_MPS;
  if (next.autoPauseStartedAt !== null) {
    if (isStopped) return next;
    next.autoPausedMs += Math.max(0, fix.timestamp - next.autoPauseStartedAt);
    next.autoPauseStartedAt = null;
    next.stoppedFixCount = 0;
    next.isSegmentBreak = true;
  }
  if (isStopped) {
    next.stoppedFixCount += 1;
    if (next.stoppedFixCount >= AUTO_PAUSE_FIX_COUNT) {
      next.autoPauseStartedAt = fix.timestamp;
      return next;
    }
  } else {
    next.stoppedFixCount = 0;
  }

  const previous = next.lastPoint;
  const startsSegment =
    previous !== null &&
    (next.isSegmentBreak ||
      fix.timestamp - previous.timestamp > SEGMENT_GAP_MS);
  next.isSegmentBreak = false;
  if (
    previous !== null &&
    !startsSegment &&
    fix.accuracy < MAX_ACCURACY_METERS &&
    previous.accuracy < MAX_ACCURACY_METERS
  ) {
    next.distanceMeters += haversineMeters(previous, fix);
  }
  next.lastPoint = {
    lat: fix.lat,
    lng: fix.lng,
    accuracy: fix.accuracy,
    timestamp: fix.timestamp,
  };
  return next;
}

/** The ride as the page would show it at `now`. */
export function rideProgress(
  totals: RideTotals,
  recording: {
    status: 'recording' | 'paused';
    startedAt: number;
    pauses: readonly RecordingPause[];
  },
  now: number,
): RideProgress {
  let pausedMs = totals.autoPausedMs;
  for (const pause of recording.pauses) {
    const end = Math.min(pause.endedAt ?? now, now);
    pausedMs += Math.max(0, end - pause.startedAt);
  }
  const autoStart = totals.autoPauseStartedAt;
  if (autoStart !== null) {
    // Up to now, or to a manual pause that took it over.
    const takenOverAt = firstPauseBetween(recording.pauses, autoStart, now);
    pausedMs += Math.max(0, (takenOverAt ?? now) - autoStart);
  }
  let status: RideProgressStatus = 'moving';
  if (recording.status === 'paused') status = 'paused';
  else if (autoStart !== null) status = 'auto-paused';
  return {
    status,
    elapsedMs: Math.max(0, now - recording.startedAt - pausedMs),
    distanceMeters: totals.distanceMeters,
  };
}

/** The earliest manual pause starting after `after` (exclusive; null for
 *  none yet) and by `through`. */
function firstPauseBetween(
  pauses: readonly RecordingPause[],
  after: number | null,
  through: number,
): number | null {
  let first: number | null = null;
  for (const { startedAt } of pauses) {
    if (after !== null && startedAt <= after) continue;
    if (startedAt > through) continue;
    if (first === null || startedAt < first) first = startedAt;
  }
  return first;
}

const EARTH_RADIUS_METERS = 6_371_000;

/** Great-circle distance between two points. */
export function haversineMeters(
  a: { lat: number; lng: number },
  b: { lat: number; lng: number },
): number {
  const toRadians = Math.PI / 180;
  const dLat = (b.lat - a.lat) * toRadians;
  const dLng = (b.lng - a.lng) * toRadians;
  const h = Math.min(
    1,
    Math.sin(dLat / 2) ** 2 +
      Math.cos(a.lat * toRadians) *
        Math.cos(b.lat * toRadians) *
        Math.sin(dLng / 2) ** 2,
  );
  return EARTH_RADIUS_METERS * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}
