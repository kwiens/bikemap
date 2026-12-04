// Elapsed time and distance of a background recording, from the journal's
// own fixes, for the lock screen: the page may be asleep, so the host keeps
// its own count.
//
// It must agree with the numbers the page shows when the rider opens the
// app, so it follows the page's rules in `applyFix` and `passesAutoPause`
// (src/hooks/useRideRecording.ts) and their constants. The page's code is
// not shared because EAS uploads only `native/` and `src/platform/`
// (`/.easignore`). Change both together.
//
// Pure and incremental: each fix folds into a small `RideTotals`, which the
// journal stores in its state file, so a ride of any length costs the same
// and its acknowledged fixes can be dropped.

import type { PositionFix, RecordingPause } from '@bikemap/platform/types';

/** Distance counts only between fixes better than this (the page's
 *  `MAX_ACCURACY_M`). */
export const MAX_ACCURACY_METERS = 30;
/** A longer silence starts a new segment, whose first step adds no distance
 *  (the page's `BACKGROUND_GAP_THRESHOLD_MS`). */
export const SEGMENT_GAP_MS = 15_000;
/** Slower than this counts as stopped (the page's `AUTO_PAUSE_SPEED`). */
export const AUTO_PAUSE_SPEED_MPS = 0.5;
/** Stopped fixes in a row before the ride auto-pauses (`AUTO_PAUSE_COUNT`). */
export const AUTO_PAUSE_FIX_COUNT = 3;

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

/** The page's `haversineDistance`. */
function haversineMeters(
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

// ---------------------------------------------------------------------------
// Stored in the journal's state file; read back defensively.

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function parseTrackPoint(value: unknown): TrackPoint | null | undefined {
  if (value === null) return null;
  if (typeof value !== 'object') return undefined;
  const { lat, lng, accuracy, timestamp } = value as Record<string, unknown>;
  if (
    !isFiniteNumber(lat) ||
    !isFiniteNumber(lng) ||
    !isFiniteNumber(accuracy) ||
    !isFiniteNumber(timestamp)
  ) {
    return undefined;
  }
  return { lat, lng, accuracy, timestamp };
}

/** Totals read back from storage, or null when they are not valid. */
export function parseRideTotals(value: unknown): RideTotals | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Record<string, unknown>;
  const lastPoint = parseTrackPoint(v.lastPoint);
  if (
    !isFiniteNumber(v.throughSeq) ||
    !isFiniteNumber(v.distanceMeters) ||
    !isFiniteNumber(v.autoPausedMs) ||
    !(v.autoPauseStartedAt === null || isFiniteNumber(v.autoPauseStartedAt)) ||
    !isFiniteNumber(v.stoppedFixCount) ||
    lastPoint === undefined ||
    !(v.lastFixAt === null || isFiniteNumber(v.lastFixAt)) ||
    typeof v.isSegmentBreak !== 'boolean'
  ) {
    return null;
  }
  return {
    throughSeq: v.throughSeq,
    distanceMeters: v.distanceMeters,
    autoPausedMs: v.autoPausedMs,
    autoPauseStartedAt: v.autoPauseStartedAt,
    stoppedFixCount: v.stoppedFixCount,
    lastPoint,
    lastFixAt: v.lastFixAt,
    isSegmentBreak: v.isSegmentBreak,
  };
}
