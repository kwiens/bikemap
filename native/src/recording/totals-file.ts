// The ride totals as the journal stores them in its state file, read back
// defensively: anything malformed is treated as missing, and the journal
// counts again from the fixes it still has.

import type { RideTotals } from '@bikemap/platform/ride-totals';

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function parseTrackPoint(value: unknown): RideTotals['lastPoint'] | undefined {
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
