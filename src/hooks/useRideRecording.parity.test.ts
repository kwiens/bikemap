/** @vitest-environment jsdom */

// The page and the Expo app must show a rider the same distance and riding
// time: the page from `useRideRecording`, the app's lock screen from
// `addFix` / `rideProgress` (src/platform/ride-totals.ts). The two apply the
// same rules in different shapes, so this runs one ride through both and
// compares them along the way. If it fails, change the rules together.

import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PlatformProvider } from '@/platform/context';
import {
  addFix,
  EMPTY_TOTALS,
  type RideTotals,
  rideProgress,
} from '@/platform/ride-totals';
import type {
  PositionFix,
  RecordedFixBatch,
  RecordingPause,
  RecordingService,
} from '@/platform/types';
import { createWebPlatform } from '@/platform/web';
import { useRideRecording } from './useRideRecording';

vi.mock('@/utils/ride-storage', () => ({
  saveRide: vi.fn().mockResolvedValue(undefined),
  saveInProgress: vi.fn().mockResolvedValue(undefined),
  clearInProgress: vi.fn().mockResolvedValue(undefined),
  loadInProgress: vi.fn().mockResolvedValue(null),
}));

const RECORDING_ID = 'parity-ride';
// About 4.4 m of latitude: a rider at 4.4 m/s, one fix a second.
const STEP_LAT = 0.00004;

describe('useRideRecording and the lock screen agree', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('crypto', { randomUUID: () => RECORDING_ID });
    // The page's own watch still runs for the location dot; it never fires
    // here, so the ride is made only of the host's fixes.
    Object.defineProperty(navigator, 'geolocation', {
      value: {
        watchPosition: vi.fn(() => 1),
        clearWatch: vi.fn(),
        getCurrentPosition: vi.fn(),
      },
      writable: true,
      configurable: true,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('on distance and riding time through stops, gaps, bad fixes and pauses', async () => {
    const ride = await startRide();
    let lat = 35;
    const move = (at: number, accuracy = 5) => {
      lat += STEP_LAT;
      ride.fixAt(at, { lat, speed: 4.4, accuracy });
    };
    const stand = (at: number) => ride.fixAt(at, { lat, speed: 0 });

    for (let s = 1; s <= 10; s += 1) move(s);
    ride.expectSame();
    // A stop long enough to auto-pause (from the third stopped fix).
    for (let s = 11; s <= 20; s += 1) stand(s);
    ride.expectSame();
    for (let s = 21; s <= 30; s += 1) move(s);
    // Signal lost for 20 s: a new segment, with no distance across the gap.
    lat += 50 * STEP_LAT;
    for (let s = 50; s <= 55; s += 1) move(s, s === 53 ? 40 : 5);
    ride.expectSame();
    // A manual pause; the rider walks off (the host stores nothing).
    ride.pause(56);
    ride.advanceTo(60);
    ride.expectSame();
    ride.resume(61);
    lat += 100 * STEP_LAT;
    for (let s = 62; s <= 70; s += 1) move(s);
    ride.expectSame();
    // A manual pause taken while auto-paused.
    for (let s = 71; s <= 76; s += 1) stand(s);
    ride.pause(80);
    ride.advanceTo(85);
    ride.expectSame();
    ride.resume(90);
    for (let s = 91; s <= 95; s += 1) move(s);
    ride.advanceTo(100);
    ride.expectSame();
  });
});

/** One background ride, fed to the hook as the host would stream it and
 *  folded into lock-screen totals alongside. Times are seconds from start. */
async function startRide() {
  const handlers = new Set<(batch: RecordedFixBatch) => void>();
  const service = {
    isBackgroundCapable: () => true,
    start: vi.fn(async () => 'background' as const),
    pause: vi.fn(),
    resume: vi.fn(),
    stop: vi.fn(),
    acknowledge: vi.fn(),
    sync: vi.fn(async () => null),
    replay: vi.fn(async (_id: string, afterSeq: number) => afterSeq),
    onFixes: (handler: (batch: RecordedFixBatch) => void) => {
      handlers.add(handler);
      return () => {
        handlers.delete(handler);
      };
    },
  } satisfies RecordingService;
  const services = { ...createWebPlatform(), recording: service };
  const wrapper = ({ children }: { children: ReactNode }) =>
    PlatformProvider({ services, children });
  const { result } = renderHook(() => useRideRecording(), { wrapper });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  const startedAt = Date.now();
  act(() => {
    result.current.startRecording();
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(service.start).toHaveBeenCalledWith(RECORDING_ID, startedAt);

  let totals: RideTotals = EMPTY_TOTALS;
  let seq = 0;
  const pauses: RecordingPause[] = [];

  function advanceTo(seconds: number): void {
    const target = startedAt + seconds * 1000;
    act(() => {
      vi.advanceTimersByTime(Math.max(0, target - Date.now()));
    });
  }

  return {
    advanceTo,

    fixAt(
      seconds: number,
      {
        lat,
        speed,
        accuracy = 5,
      }: { lat: number; speed: number; accuracy?: number },
    ) {
      advanceTo(seconds);
      seq += 1;
      const fix: PositionFix = {
        lng: -85.31,
        lat,
        accuracy,
        altitude: 200,
        altitudeAccuracy: 5,
        speed,
        heading: null,
        timestamp: Date.now(),
      };
      totals = addFix(totals, seq, fix, pauses);
      act(() => {
        for (const handler of [...handlers]) {
          handler({ recordingId: RECORDING_ID, firstSeq: seq, fixes: [fix] });
        }
      });
    },

    pause(seconds: number) {
      advanceTo(seconds);
      act(() => {
        result.current.pauseRecording();
      });
      pauses.push({ startedAt: Date.now(), endedAt: null });
    },

    resume(seconds: number) {
      advanceTo(seconds);
      act(() => {
        result.current.resumeRecording();
      });
      const open = pauses[pauses.length - 1];
      if (open) open.endedAt = Date.now();
    },

    expectSame() {
      // The hook's clock ticks once a second; read it just after a tick.
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      const progress = rideProgress(
        totals,
        {
          status: pauses.some((p) => p.endedAt === null)
            ? 'paused'
            : 'recording',
          startedAt,
          pauses,
        },
        Date.now(),
      );
      expect(result.current.liveDistance).toBeCloseTo(
        progress.distanceMeters,
        6,
      );
      expect(result.current.elapsedTime).toBe(
        Math.floor(progress.elapsedMs / 1000),
      );
    },
  };
}
