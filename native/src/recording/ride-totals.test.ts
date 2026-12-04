import { describe, expect, it } from 'vitest';
import type { PositionFix, RecordingPause } from '@bikemap/platform/types';
import {
  addFix,
  EMPTY_TOTALS,
  parseRideTotals,
  rideProgress,
  type RideTotals,
} from './ride-totals';

const T0 = 1_000_000;
// About 11.1 m of latitude.
const STEP_LAT = 0.0001;

function fix(
  seconds: number,
  options: { lat?: number; speed?: number | null; accuracy?: number } = {},
): PositionFix {
  return {
    lng: -85.31,
    lat: options.lat ?? 35 + seconds * STEP_LAT,
    accuracy: options.accuracy ?? 5,
    altitude: null,
    altitudeAccuracy: null,
    speed: options.speed === undefined ? 4 : options.speed,
    heading: null,
    timestamp: T0 + seconds * 1000,
  };
}

function fold(
  fixes: PositionFix[],
  pauses: RecordingPause[] = [],
  from: RideTotals = EMPTY_TOTALS,
): RideTotals {
  return fixes.reduce(
    (totals, f, i) => addFix(totals, from.throughSeq + i + 1, f, pauses),
    from,
  );
}

const recording = (pauses: RecordingPause[] = []) => ({
  status: 'recording' as const,
  startedAt: T0,
  pauses,
});

describe('addFix', () => {
  it('adds the distance between consecutive fixes', () => {
    const totals = fold([fix(1), fix(2), fix(3)]);
    expect(totals.distanceMeters).toBeCloseTo(2 * 11.12, 1);
    expect(totals.throughSeq).toBe(3);
  });

  it('skips steps from or to an inaccurate fix', () => {
    const totals = fold([fix(1), fix(2, { accuracy: 30 }), fix(3), fix(4)]);
    expect(totals.distanceMeters).toBeCloseTo(11.12, 1);
  });

  it('starts a new segment after a gap, without bridging it', () => {
    const totals = fold([fix(1), fix(2), fix(40), fix(41)]);
    expect(totals.distanceMeters).toBeCloseTo(2 * 11.12, 1);
  });

  it('ignores sequence numbers it has already counted', () => {
    const once = fold([fix(1), fix(2)]);
    expect(addFix(once, 2, fix(3), [])).toBe(once);
  });

  it('auto-pauses after three stopped fixes and counts the stop as paused', () => {
    const totals = fold([
      fix(1),
      fix(2),
      fix(3, { lat: 35.0003, speed: 0 }),
      fix(4, { lat: 35.0003, speed: 0 }),
      fix(5, { lat: 35.0003, speed: 0 }), // auto-pauses here
      fix(20, { lat: 35.0003, speed: 0 }),
      fix(30, { lat: 35.0004 }), // moving again: a new segment
      fix(31, { lat: 35.0005 }),
    ]);
    expect(totals.autoPauseStartedAt).toBeNull();
    expect(totals.autoPausedMs).toBe(25_000);
    // 1→2→3→4 (the stopped fixes before the pause still join the track,
    // as on the page), then 30→31.
    expect(totals.distanceMeters).toBeCloseTo(3 * 11.12, 1);
  });

  it('treats a missing speed as moving', () => {
    const totals = fold([1, 2, 3, 4].map((s) => fix(s, { speed: null })));
    expect(totals.autoPauseStartedAt).toBeNull();
  });

  it('breaks the track at a manual pause and hands it an auto-pause', () => {
    const pauses = [{ startedAt: T0 + 10_000, endedAt: T0 + 60_000 }];
    const totals = fold(
      [
        fix(1),
        fix(2, { speed: 0 }),
        fix(3, { speed: 0 }),
        fix(4, { speed: 0 }), // auto-paused at 4 s
        // The journal drops fixes inside the pause; the next is after it.
        fix(61, { lat: 36 }),
        fix(62, { lat: 36.0001 }),
      ],
      pauses,
    );
    // The auto-pause lasted until the manual pause took over at 10 s.
    expect(totals.autoPausedMs).toBe(6000);
    // No jump to latitude 36; 61→62 counts.
    expect(totals.distanceMeters).toBeCloseTo(3 * 11.12, 0);
    expect(rideProgress(totals, recording(pauses), T0 + 62_000).elapsedMs).toBe(
      62_000 - 6000 - 50_000,
    );
  });
});

describe('rideProgress', () => {
  it('is wall time since the start while moving', () => {
    const totals = fold([fix(1), fix(2)]);
    expect(rideProgress(totals, recording(), T0 + 90_000)).toEqual({
      status: 'moving',
      elapsedMs: 90_000,
      distanceMeters: totals.distanceMeters,
    });
  });

  it('stops the clock during an auto-pause in progress', () => {
    const totals = fold([
      fix(1, { speed: 0 }),
      fix(2, { speed: 0 }),
      fix(3, { speed: 0 }),
    ]);
    const progress = rideProgress(totals, recording(), T0 + 100_000);
    expect(progress.status).toBe('auto-paused');
    expect(progress.elapsedMs).toBe(3000);
  });

  it('stops the clock during a manual pause, open or ended', () => {
    const totals = fold([fix(1)]);
    const open = [{ startedAt: T0 + 10_000, endedAt: null }];
    const paused = rideProgress(
      totals,
      { status: 'paused', startedAt: T0, pauses: open },
      T0 + 40_000,
    );
    expect(paused).toMatchObject({ status: 'paused', elapsedMs: 10_000 });

    const ended = [{ startedAt: T0 + 10_000, endedAt: T0 + 40_000 }];
    expect(rideProgress(totals, recording(ended), T0 + 50_000).elapsedMs).toBe(
      20_000,
    );
  });

  it('does not count an auto-pause twice when a manual pause takes it over', () => {
    const totals = fold([
      fix(1, { speed: 0 }),
      fix(2, { speed: 0 }),
      fix(3, { speed: 0 }), // auto-paused at 3 s
    ]);
    const pauses = [{ startedAt: T0 + 10_000, endedAt: null }];
    const progress = rideProgress(
      totals,
      { status: 'paused', startedAt: T0, pauses },
      T0 + 30_000,
    );
    expect(progress.elapsedMs).toBe(3000);
  });
});

describe('parseRideTotals', () => {
  it('reads back what it wrote', () => {
    const totals = fold([fix(1), fix(2, { speed: 0 })]);
    expect(parseRideTotals(JSON.parse(JSON.stringify(totals)))).toEqual(totals);
  });

  it('rejects anything malformed', () => {
    expect(parseRideTotals(undefined)).toBeNull();
    expect(
      parseRideTotals({ ...EMPTY_TOTALS, distanceMeters: 'far' }),
    ).toBeNull();
    expect(
      parseRideTotals({ ...EMPTY_TOTALS, lastPoint: { lat: 1 } }),
    ).toBeNull();
  });
});
