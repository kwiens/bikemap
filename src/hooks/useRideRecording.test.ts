/** @vitest-environment jsdom */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import type { ReactNode } from 'react';
import { useRideRecording } from './useRideRecording';
import { MAP_EVENTS } from '@/events';
import { PlatformProvider } from '@/platform/context';
import type {
  PositionFix,
  RecordedFixBatch,
  RecordingMode,
  RecordingService,
  RecordingSnapshot,
} from '@/platform/types';
import { createWebPlatform } from '@/platform/web';
import { clearMapReady, setMapReady } from '@/utils/map-ready';

// Mock ride-storage
vi.mock('@/utils/ride-storage', () => ({
  saveRide: vi.fn().mockResolvedValue(undefined),
  saveInProgress: vi.fn().mockResolvedValue(undefined),
  clearInProgress: vi.fn().mockResolvedValue(undefined),
  loadInProgress: vi.fn().mockResolvedValue(null),
}));

// Keep the real elevation calculations; mock saved statistics and distance
vi.mock('@/utils/ride-stats', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/utils/ride-stats')>();
  return {
    ...actual,
    computeRideStats: vi.fn().mockReturnValue({
      distance: 1000,
      movingTime: 600000,
      avgSpeed: 1.67,
      maxSpeed: 3.0,
      elevationGain: 50,
      elevationLoss: 30,
    }),
    computeBounds: vi.fn().mockReturnValue([-85.3, 35.0, -85.2, 35.1]),
    haversineDistance: vi.fn().mockReturnValue(100),
  };
});

// Mock ride data
vi.mock('@/data/ride', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/data/ride')>()),
  generateRideName: vi.fn().mockReturnValue('Test Ride'),
}));

// Track watchPosition callbacks
let positionCallback: PositionCallback | null = null;
let errorCallback: PositionErrorCallback | null = null;

function mockGeolocation() {
  const geo = {
    watchPosition: vi.fn((success, error) => {
      positionCallback = success;
      errorCallback = error;
      return 42; // watch ID
    }),
    clearWatch: vi.fn(),
    getCurrentPosition: vi.fn(),
  };
  Object.defineProperty(navigator, 'geolocation', {
    value: geo,
    writable: true,
    configurable: true,
  });
  return geo;
}

function simulatePosition(
  lng: number,
  lat: number,
  options: {
    speed?: number | null;
    accuracy?: number;
    altitude?: number;
  } = {},
) {
  positionCallback?.({
    coords: {
      longitude: lng,
      latitude: lat,
      speed: options.speed === undefined ? 3.0 : options.speed,
      accuracy: options.accuracy ?? 5,
      altitude: options.altitude ?? 200,
      heading: 0,
      altitudeAccuracy: 5,
    },
    timestamp: Date.now(),
  } as GeolocationPosition);
}

describe('useRideRecording', () => {
  let geo: ReturnType<typeof mockGeolocation>;

  beforeEach(() => {
    vi.useFakeTimers();
    geo = mockGeolocation();
    positionCallback = null;
    errorCallback = null;

    // Mock crypto.randomUUID
    vi.stubGlobal('crypto', {
      randomUUID: vi.fn().mockReturnValue('test-uuid'),
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('starts with default state', () => {
    const { result } = renderHook(() => useRideRecording());

    expect(result.current.isRecording).toBe(false);
    expect(result.current.isPaused).toBe(false);
    expect(result.current.elapsedTime).toBe(0);
    expect(result.current.liveDistance).toBe(0);
  });

  it('startRecording begins GPS watch and sets isRecording', async () => {
    const { result } = await renderRestored();

    act(() => {
      result.current.startRecording();
    });

    expect(result.current.isRecording).toBe(true);
    expect(geo.watchPosition).toHaveBeenCalled();
  });

  it('dispatches RIDE_RECORDING_START event on start', async () => {
    const events: string[] = [];
    const handler = (e: Event) => events.push(e.type);
    window.addEventListener(MAP_EVENTS.RIDE_RECORDING_START, handler);
    try {
      const { result } = await renderRestored();

      act(() => {
        result.current.startRecording();
      });

      expect(events).toContain(MAP_EVENTS.RIDE_RECORDING_START);
    } finally {
      window.removeEventListener(MAP_EVENTS.RIDE_RECORDING_START, handler);
    }
  });

  it('dispatches RIDE_RECORDING_UPDATE on GPS position', async () => {
    const events: CustomEvent[] = [];
    const handler = (e: Event) => events.push(e as CustomEvent);
    window.addEventListener(MAP_EVENTS.RIDE_RECORDING_UPDATE, handler);
    try {
      const { result } = await renderRestored();

      act(() => {
        result.current.startRecording();
      });

      act(() => {
        simulatePosition(-85.3, 35.0);
      });

      expect(events).toHaveLength(1);
      expect(events[0].detail.point).toEqual([-85.3, 35.0]);
    } finally {
      window.removeEventListener(MAP_EVENTS.RIDE_RECORDING_UPDATE, handler);
    }
  });

  it('pause and resume toggle isPaused', async () => {
    const { result } = await renderRestored();

    act(() => {
      result.current.startRecording();
    });

    act(() => {
      result.current.pauseRecording();
    });
    expect(result.current.isPaused).toBe(true);

    act(() => {
      result.current.resumeRecording();
    });
    expect(result.current.isPaused).toBe(false);
  });

  it('persists a segment break on the first point after manual resume', async () => {
    const { saveRide } = await import('@/utils/ride-storage');
    const { result } = await renderRestored();

    act(() => {
      result.current.startRecording();
      simulatePosition(-85.3, 35);
      simulatePosition(-85.299, 35.001);
    });
    act(() => {
      result.current.pauseRecording();
      simulatePosition(-100, 40);
    });
    act(() => {
      result.current.resumeRecording();
      simulatePosition(-121.3, 44);
    });

    await act(async () => {
      await result.current.stopRecording();
    });

    const ride = (saveRide as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[0];
    expect(ride.points).toHaveLength(3);
    expect(ride.points[2].segmentStart).toBe(true);
  });

  it('stopRecording returns null for short rides (< 2 points)', async () => {
    const { result } = await renderRestored();

    act(() => {
      result.current.startRecording();
    });

    // Only 1 point — too short
    act(() => {
      simulatePosition(-85.3, 35.0);
    });

    let ride: unknown;
    await act(async () => {
      ride = await result.current.stopRecording();
    });

    expect(ride).toBeNull();
    expect(result.current.isRecording).toBe(false);
  });

  it('stopRecording saves and returns ride with 2+ points', async () => {
    const { saveRide } = await import('@/utils/ride-storage');
    const { result } = await renderRestored();

    act(() => {
      result.current.startRecording();
    });

    act(() => {
      simulatePosition(-85.3, 35.0);
      simulatePosition(-85.31, 35.01);
    });

    let ride: unknown;
    await act(async () => {
      ride = await result.current.stopRecording();
    });

    expect(ride).not.toBeNull();
    expect(saveRide).toHaveBeenCalled();
    expect(result.current.isRecording).toBe(false);
  });

  it('dispatches RIDE_RECORDING_STOP on successful stop', async () => {
    const events: string[] = [];
    const handler = (e: Event) => events.push(e.type);
    window.addEventListener(MAP_EVENTS.RIDE_RECORDING_STOP, handler);

    try {
      const { result } = await renderRestored();

      act(() => {
        result.current.startRecording();
      });

      act(() => {
        simulatePosition(-85.3, 35.0);
        simulatePosition(-85.31, 35.01);
      });

      await act(async () => {
        await result.current.stopRecording();
      });

      expect(events).toContain(MAP_EVENTS.RIDE_RECORDING_STOP);
    } finally {
      window.removeEventListener(MAP_EVENTS.RIDE_RECORDING_STOP, handler);
    }
  });

  it('dispatches RIDE_RECORDING_STOP even when ride is too short', async () => {
    const events: string[] = [];
    const handler = (e: Event) => events.push(e.type);
    window.addEventListener(MAP_EVENTS.RIDE_RECORDING_STOP, handler);

    try {
      const { result } = await renderRestored();

      act(() => {
        result.current.startRecording();
      });

      await act(async () => {
        const ride = await result.current.stopRecording();
        expect(ride).toBeNull();
      });

      expect(events).toContain(MAP_EVENTS.RIDE_RECORDING_STOP);
    } finally {
      window.removeEventListener(MAP_EVENTS.RIDE_RECORDING_STOP, handler);
    }
  });

  it('starts a fresh elevation filter after moving while manually paused', async () => {
    const { result } = await renderRestored();
    act(() => {
      result.current.startRecording();
    });
    act(() => {
      simulatePosition(-85.3, 35, { altitude: 100 });
    });
    act(() => {
      result.current.pauseRecording();
    });
    act(() => {
      result.current.resumeRecording();
    });
    act(() => {
      for (const altitude of [1000, 1010, 1020, 1030]) {
        simulatePosition(-85.2, 35, { altitude });
      }
    });
    // Only the new segment's smoothed climb, never the paused 900 m jump.
    expect(result.current.liveElevationGain).toBeCloseTo(5.61);
  });

  it('auto-pauses silently without updating UI isPaused state', async () => {
    const { result } = await renderRestored();

    act(() => {
      result.current.startRecording();
    });

    // 3 consecutive low-speed readings trigger auto-pause (silent — refs only)
    act(() => {
      simulatePosition(-85.3, 35.0, { speed: 0.1 });
      simulatePosition(-85.3, 35.0, { speed: 0.1 });
      simulatePosition(-85.3, 35.0, { speed: 0.1 });
    });

    // Auto-pause doesn't flip isPaused — only manual pause does
    expect(result.current.isPaused).toBe(false);
  });

  it('keeps recording when the device does not report speed', async () => {
    const points = vi.fn();
    window.addEventListener(MAP_EVENTS.RIDE_RECORDING_UPDATE, points);
    try {
      const { result } = await renderRestored();
      act(() => result.current.startRecording());
      act(() => {
        for (const lng of [-85.3, -85.31, -85.32, -85.33]) {
          simulatePosition(lng, 35, { speed: null });
        }
      });
      expect(points).toHaveBeenCalledTimes(4);
    } finally {
      window.removeEventListener(MAP_EVENTS.RIDE_RECORDING_UPDATE, points);
    }
  });

  it('cleans up on GPS permission error', async () => {
    const onNotify = vi.fn();
    const { result } = await renderRestored(onNotify);

    act(() => {
      result.current.startRecording();
    });

    // Simulate permission denied
    act(() => {
      errorCallback?.({
        code: 1,
        message: 'Permission denied',
        PERMISSION_DENIED: 1,
        POSITION_UNAVAILABLE: 2,
        TIMEOUT: 3,
      });
    });

    expect(result.current.isRecording).toBe(false);
    expect(onNotify).toHaveBeenCalledWith(
      'Location permission denied — cannot record ride',
    );
  });

  it('dispatches RIDE_RECORDING_STOP when GPS fails fatally mid-ride', async () => {
    // The map tears down its recording mode (live track, wake lock, trail
    // auto-detect) on this event. A fatal GPS error used to skip it and leave
    // the map recording with no recorder behind it.
    const events: CustomEvent[] = [];
    const handler = (e: Event) => events.push(e as CustomEvent);
    window.addEventListener(MAP_EVENTS.RIDE_RECORDING_STOP, handler);

    try {
      const { result } = await renderRestored();

      act(() => {
        result.current.startRecording();
      });
      act(() => {
        simulatePosition(-85.3, 35.0);
      });
      act(() => {
        // Permission revoked mid-ride (a loss of signal is not fatal).
        errorCallback?.({
          code: 1,
          message: 'Permission revoked',
          PERMISSION_DENIED: 1,
          POSITION_UNAVAILABLE: 2,
          TIMEOUT: 3,
        });
      });

      expect(events).toHaveLength(1);
      expect(events[0].detail).toEqual({});
      expect(result.current.isRecording).toBe(false);
    } finally {
      window.removeEventListener(MAP_EVENTS.RIDE_RECORDING_STOP, handler);
    }
  });

  it('keeps the in-progress record for recovery when GPS fails fatally mid-ride', async () => {
    const { saveInProgress, clearInProgress } = await import(
      '@/utils/ride-storage'
    );
    const { result } = await renderRestored();

    act(() => {
      result.current.startRecording();
    });
    act(() => {
      simulatePosition(-85.3, 35.0);
      simulatePosition(-85.31, 35.01);
    });
    act(() => {
      // Permission revoked mid-ride (a loss of signal is not fatal).
      errorCallback?.({
        code: 1,
        message: 'Permission revoked',
        PERMISSION_DENIED: 1,
        POSITION_UNAVAILABLE: 2,
        TIMEOUT: 3,
      });
    });
    await settleLoadCheck();

    expect(saveInProgress).toHaveBeenCalledWith(
      expect.objectContaining({ points: expect.any(Array) }),
    );
    expect(clearInProgress).not.toHaveBeenCalled();
    expect(result.current.hasRecovery).toBe(true);
    expect(result.current.isRecording).toBe(false);
  });

  it('keeps recording through a loss of signal and warns once', async () => {
    const onNotify = vi.fn();
    const { result } = await renderRestored(onNotify);
    act(() => {
      result.current.startRecording();
    });
    act(() => {
      simulatePosition(-85.3, 35.0);
    });
    const lost = { code: 2, message: 'location unknown' };
    act(() => {
      errorCallback?.(lost as GeolocationPositionError);
      errorCallback?.(lost as GeolocationPositionError);
    });
    expect(result.current.isRecording).toBe(true);
    expect(onNotify).toHaveBeenCalledTimes(1);
    expect(onNotify).toHaveBeenCalledWith('GPS signal lost — still recording');

    // Signal back, then lost again: a fresh warning.
    act(() => {
      simulatePosition(-85.31, 35.01);
      errorCallback?.(lost as GeolocationPositionError);
    });
    expect(onNotify).toHaveBeenCalledTimes(2);
    expect(result.current.isRecording).toBe(true);
  });

  describe('haptics', () => {
    async function renderWithHaptics() {
      const play = vi.fn();
      const services = {
        ...createWebPlatform(),
        haptics: { play },
      };
      const wrapper = ({ children }: { children: ReactNode }) =>
        PlatformProvider({ services, children });
      const hook = renderHook(() => useRideRecording(), { wrapper });
      await settleLoadCheck();
      return { ...hook, play };
    }

    it('warns once per loss of signal mid-ride', async () => {
      const { result, play } = await renderWithHaptics();
      act(() => {
        result.current.startRecording();
      });
      act(() => {
        simulatePosition(-85.3, 35.0);
      });
      const lost = { code: 2, message: 'location unknown' };
      act(() => {
        errorCallback?.(lost as GeolocationPositionError);
        errorCallback?.(lost as GeolocationPositionError);
      });
      expect(play.mock.calls).toEqual([['warning']]);
    });

    it('plays success only once a finished ride is saved', async () => {
      const { result, play } = await renderWithHaptics();
      act(() => {
        result.current.startRecording();
      });
      await act(async () => {
        await result.current.stopRecording();
      });
      // Too short to save: no success.
      expect(play).not.toHaveBeenCalled();

      act(() => {
        result.current.startRecording();
      });
      act(() => {
        simulatePosition(-85.3, 35.0);
        simulatePosition(-85.31, 35.01);
      });
      await act(async () => {
        await result.current.stopRecording();
      });
      expect(play.mock.calls).toEqual([['success']]);
    });
  });

  it('dispatches RIDE_RECORDING_STOP exactly once per stop, with the ride id', async () => {
    const events: CustomEvent[] = [];
    const handler = (e: Event) => events.push(e as CustomEvent);
    window.addEventListener(MAP_EVENTS.RIDE_RECORDING_STOP, handler);

    try {
      const { result } = await renderRestored();

      act(() => {
        result.current.startRecording();
      });
      act(() => {
        simulatePosition(-85.3, 35.0);
        simulatePosition(-85.31, 35.01);
      });

      let rideId: string | undefined;
      await act(async () => {
        rideId = (await result.current.stopRecording())?.id;
      });

      expect(rideId).toBeDefined();
      expect(events).toHaveLength(1);
      expect(events[0].detail).toEqual({ rideId });
    } finally {
      window.removeEventListener(MAP_EVENTS.RIDE_RECORDING_STOP, handler);
    }
  });

  it('reports the stop outcome through onNotify', async () => {
    const onNotify = vi.fn();
    const { result } = await renderRestored(onNotify);

    act(() => {
      result.current.startRecording();
    });
    await act(async () => {
      await result.current.stopRecording();
    });
    expect(onNotify).toHaveBeenLastCalledWith(
      'Ride too short to save — keep recording longer',
    );

    act(() => {
      result.current.startRecording();
    });
    act(() => {
      simulatePosition(-85.3, 35.0);
      simulatePosition(-85.31, 35.01);
    });
    await act(async () => {
      await result.current.stopRecording();
    });
    expect(onNotify).toHaveBeenLastCalledWith('Ride saved!');
  });

  it('freezes GPS and ignores queued errors while Finish is saving', async () => {
    const { saveInProgress, saveRide } = await import('@/utils/ride-storage');
    let finishCheckpoint!: () => void;
    vi.mocked(saveInProgress).mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishCheckpoint = resolve;
        }),
    );
    const onNotify = vi.fn();
    const events: CustomEvent[] = [];
    const handler = (e: Event) => events.push(e as CustomEvent);
    window.addEventListener(MAP_EVENTS.RIDE_RECORDING_STOP, handler);
    try {
      const { result } = await renderRestored(onNotify);
      act(() => {
        result.current.startRecording();
      });
      act(() => {
        simulatePosition(-85.3, 35.0);
        simulatePosition(-85.31, 35.01);
      });
      let stopping!: ReturnType<typeof result.current.stopRecording>;
      act(() => {
        stopping = result.current.stopRecording();
      });
      expect(geo.clearWatch).toHaveBeenCalledWith(42);
      act(() => {
        simulatePosition(-85.32, 35.02);
        errorCallback?.({ code: 2 } as GeolocationPositionError);
        vi.advanceTimersByTime(10_000);
      });
      expect(events).toHaveLength(0);
      expect(onNotify).not.toHaveBeenCalled();
      expect(saveInProgress).toHaveBeenCalledTimes(1);
      await act(async () => {
        finishCheckpoint();
        await stopping;
      });
      const savedRide = vi.mocked(saveRide).mock.calls[0][0];
      expect(savedRide.points).toHaveLength(2);
      expect(savedRide.endTime).toBe(savedRide.points[1].timestamp);
      expect(events).toHaveLength(1);
      expect(events[0].detail).toEqual({ rideId: 'test-uuid' });
      expect(onNotify).toHaveBeenCalledExactlyOnceWith('Ride saved!');
    } finally {
      window.removeEventListener(MAP_EVENTS.RIDE_RECORDING_STOP, handler);
    }
  });

  it('ignores callbacks from a failed GPS session after starting another ride', async () => {
    const onNotify = vi.fn();
    const { result } = await renderRestored(onNotify);
    act(() => {
      result.current.startRecording();
    });
    const oldError = errorCallback;
    act(() => {
      oldError?.({ code: 2 } as GeolocationPositionError);
    });
    act(() => {
      result.current.startRecording();
    });
    onNotify.mockClear();
    act(() => {
      oldError?.({ code: 1 } as GeolocationPositionError);
    });
    expect(result.current.isRecording).toBe(true);
    expect(onNotify).not.toHaveBeenCalled();
    expect(geo.clearWatch).toHaveBeenCalledTimes(1);
  });

  it('checkpoints a short ride and keeps recovery when the save throws', async () => {
    const { saveRide, saveInProgress, clearInProgress } = await import(
      '@/utils/ride-storage'
    );
    (saveRide as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new Error('quota'),
    );
    const consoleError = vi
      .spyOn(console, 'error')
      .mockImplementation(() => {});
    const onNotify = vi.fn();
    const { result } = await renderRestored(onNotify);

    act(() => {
      result.current.startRecording();
    });
    act(() => {
      simulatePosition(-85.3, 35.0);
      simulatePosition(-85.31, 35.01);
    });
    let ride: unknown;
    await act(async () => {
      ride = await result.current.stopRecording();
    });

    expect(ride).toBeNull();
    expect(saveInProgress).toHaveBeenCalledWith(
      expect.objectContaining({
        points: expect.arrayContaining([
          expect.objectContaining({ lng: -85.3 }),
          expect.objectContaining({ lng: -85.31 }),
        ]),
      }),
    );
    expect(clearInProgress).not.toHaveBeenCalled();
    expect(onNotify).toHaveBeenCalledTimes(1);
    expect(onNotify).toHaveBeenCalledWith(
      'Could not save your ride — open Rides to recover it.',
    );
    expect(result.current.hasRecovery).toBe(true);
    consoleError.mockRestore();
  });

  it('aborts startup cleanly when the device has no geolocation', async () => {
    Object.defineProperty(navigator, 'geolocation', {
      value: undefined,
      writable: true,
      configurable: true,
    });
    const lifecycle: string[] = [];
    const handler = (e: Event) => lifecycle.push(e.type);
    window.addEventListener(MAP_EVENTS.RIDE_RECORDING_START, handler);
    window.addEventListener(MAP_EVENTS.RIDE_RECORDING_STOP, handler);
    const onNotify = vi.fn();

    try {
      const { result } = await renderRestored(onNotify);
      await act(async () => {
        result.current.startRecording();
      });
      expect(result.current.isRecording).toBe(false);
      expect(onNotify).toHaveBeenCalledWith(
        'GPS unavailable — check your device settings',
      );
      // The map saw a start and then a stop, in that order — never a stop
      // followed by a start, which would leave it in recording mode.
      expect(lifecycle).toEqual([
        MAP_EVENTS.RIDE_RECORDING_START,
        MAP_EVENTS.RIDE_RECORDING_STOP,
      ]);
      // And a second attempt is not blocked by a leaked subscription.
      await act(async () => {
        result.current.startRecording();
      });
      expect(onNotify).toHaveBeenCalledTimes(2);
    } finally {
      window.removeEventListener(MAP_EVENTS.RIDE_RECORDING_START, handler);
      window.removeEventListener(MAP_EVENTS.RIDE_RECORDING_STOP, handler);
    }
  });

  it('clears the recovery record when a continued ride is saved before any fix', async () => {
    const { loadInProgress, clearInProgress, saveRide } = await import(
      '@/utils/ride-storage'
    );
    (loadInProgress as ReturnType<typeof vi.fn>).mockResolvedValue({
      startTime: Date.now() - 60000,
      points: [
        { lng: -85.3, lat: 35.0, altitude: 200, timestamp: Date.now() - 60000 },
        { lng: -85.31, lat: 35.01, altitude: 210, timestamp: Date.now() },
      ],
    });
    const { result } = await renderRestored();
    await act(async () => {
      await result.current.continueRide();
    });
    (clearInProgress as ReturnType<typeof vi.fn>).mockClear();

    // Finish before the GPS has produced a single fix.
    await act(async () => {
      await result.current.stopRecording();
    });

    expect(saveRide).toHaveBeenCalled();
    expect(clearInProgress).toHaveBeenCalled();
    expect(result.current.hasRecovery).toBe(false);
    (loadInProgress as ReturnType<typeof vi.fn>).mockResolvedValue(null);
  });

  it('saves a recovered ride once even when Save it is tapped twice', async () => {
    const { loadInProgress, saveRide } = await import('@/utils/ride-storage');
    (loadInProgress as ReturnType<typeof vi.fn>).mockResolvedValue({
      startTime: Date.now() - 60000,
      points: [
        { lng: -85.3, lat: 35.0, altitude: 200, timestamp: Date.now() - 60000 },
        { lng: -85.31, lat: 35.01, altitude: 210, timestamp: Date.now() },
      ],
    });
    (saveRide as ReturnType<typeof vi.fn>).mockClear();
    const { result } = renderHook(() => useRideRecording());

    let rides: unknown[] = [];
    await act(async () => {
      rides = await Promise.all([
        result.current.recoverRide(),
        result.current.recoverRide(),
      ]);
    });

    expect(saveRide).toHaveBeenCalledTimes(1);
    expect(rides.filter(Boolean)).toHaveLength(1);
    (loadInProgress as ReturnType<typeof vi.fn>).mockResolvedValue(null);
  });

  it('checks for crash recovery on mount', async () => {
    const { loadInProgress } = await import('@/utils/ride-storage');
    (loadInProgress as ReturnType<typeof vi.fn>).mockResolvedValue({
      startTime: Date.now() - 60000,
      points: [
        { lng: -85.3, lat: 35.0, altitude: 200, timestamp: Date.now() - 60000 },
        { lng: -85.31, lat: 35.01, altitude: 210, timestamp: Date.now() },
      ],
    });

    const { result } = renderHook(() => useRideRecording());

    // Wait for async loadInProgress
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(result.current.hasRecovery).toBe(true);
  });

  it('warns about a background gap in the browser', async () => {
    const onNotify = vi.fn();
    const { result } = await renderRestored(onNotify);
    act(() => {
      result.current.startRecording();
    });
    act(() => {
      simulatePosition(-85.3, 35.0);
    });
    vi.advanceTimersByTime(60_000);
    showPage();
    expect(onNotify).toHaveBeenCalledWith(
      'GPS paused while app was in background — gap in track',
    );
  });

  describe('background recording in the native shell', () => {
    const RECORDING_ID = 'test-uuid';

    function hostFix(timestamp: number, lng = -85.3): PositionFix {
      return {
        lng,
        lat: 35.0,
        accuracy: 5,
        altitude: 200,
        altitudeAccuracy: 5,
        speed: 3,
        heading: 0,
        timestamp,
      };
    }

    /** A host recording service the test drives by hand. */
    function fakeRecording(
      options: {
        mode?: RecordingMode | Promise<RecordingMode>;
        open?: RecordingSnapshot | null;
        /** What the facade says before the host has announced itself. */
        isBackgroundCapable?: boolean;
      } = {},
    ) {
      const fixHandlers = new Set<(batch: RecordedFixBatch) => void>();
      let queuedReplay: RecordedFixBatch[] = [];
      const emit = (
        batch: Omit<RecordedFixBatch, 'recordingId'> & {
          recordingId?: string;
        },
      ) => {
        const full = { recordingId: RECORDING_ID, ...batch };
        for (const handler of [...fixHandlers]) handler(full);
      };
      const service = {
        isBackgroundCapable: () => options.isBackgroundCapable ?? true,
        start: vi.fn(async () => options.mode ?? 'background'),
        pause: vi.fn(),
        resume: vi.fn(),
        stop: vi.fn(),
        acknowledge: vi.fn(),
        sync: vi.fn(async () => options.open ?? null),
        replay: vi.fn(async (_recordingId: string, afterSeq: number) => {
          const batches = queuedReplay;
          queuedReplay = [];
          let through = afterSeq;
          for (const batch of batches) {
            for (const handler of [...fixHandlers]) handler(batch);
            through = batch.firstSeq + batch.fixes.length - 1;
          }
          return through;
        }),
        onFixes: (handler: (batch: RecordedFixBatch) => void) => {
          fixHandlers.add(handler);
          return () => {
            fixHandlers.delete(handler);
          };
        },
      } satisfies RecordingService;
      return {
        service,
        emit,
        queueReplay(...batches: RecordedFixBatch[]) {
          queuedReplay = batches;
        },
      };
    }

    function renderWith(
      recording: RecordingService,
      onNotify?: (message: string) => void,
    ) {
      const services = { ...createWebPlatform(), recording };
      const wrapper = ({ children }: { children: ReactNode }) =>
        // A plain function: the provider only renders its context.
        PlatformProvider({ services, children });
      return renderHook(() => useRideRecording(onNotify), { wrapper });
    }

    async function settle() {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
    }

    async function startInBackground(rec: ReturnType<typeof fakeRecording>) {
      const hook = renderWith(rec.service);
      await settle();
      act(() => {
        hook.result.current.startRecording();
      });
      await settle();
      return hook;
    }

    beforeEach(async () => {
      const storage = await import('@/utils/ride-storage');
      vi.mocked(storage.saveInProgress).mockClear();
      vi.mocked(storage.saveRide).mockClear();
      vi.mocked(storage.loadInProgress).mockResolvedValue(null);
    });

    it('asks the host to record and takes the ride from its fixes, not the watch', async () => {
      const rec = fakeRecording();
      const { result } = await startInBackground(rec);
      expect(rec.service.start).toHaveBeenCalledWith(
        RECORDING_ID,
        expect.any(Number),
      );

      const t = Date.now();
      act(() => {
        simulatePosition(-85.31, 35.0); // the marker's watch: not the ride
        rec.emit({
          firstSeq: 1,
          fixes: [hostFix(t + 1000), hostFix(t + 2000), hostFix(t + 3000)],
        });
      });
      expect(result.current.liveDistance).toBe(200);
    });

    it('counts a redelivered or overlapping batch once', async () => {
      const rec = fakeRecording();
      const { result } = await startInBackground(rec);
      const t = Date.now();
      act(() => {
        rec.emit({
          firstSeq: 1,
          fixes: [hostFix(t + 1000), hostFix(t + 2000)],
        });
        rec.emit({
          firstSeq: 1,
          fixes: [hostFix(t + 1000), hostFix(t + 2000)],
        });
        rec.emit({
          firstSeq: 2,
          fixes: [hostFix(t + 2000), hostFix(t + 3000)],
        });
      });
      expect(result.current.liveDistance).toBe(200);
    });

    it('drops the host copy of a reading the watch already gave', async () => {
      let switchToHost!: (mode: RecordingMode) => void;
      const rec = fakeRecording({
        mode: new Promise<RecordingMode>((resolve) => {
          switchToHost = resolve;
        }),
      });
      const { result } = renderWith(rec.service);
      await settle();
      act(() => {
        result.current.startRecording();
      });
      // While the host asks for permission, the watch records.
      const t = Date.now();
      act(() => {
        simulatePosition(-85.3, 35.0);
      });
      switchToHost('background');
      await settle();
      act(() => {
        rec.emit({ firstSeq: 1, fixes: [hostFix(t), hostFix(t + 1000)] });
      });
      expect(result.current.liveDistance).toBe(100);
    });

    it('fetches skipped fixes again, in order, when a batch arrives out of sequence', async () => {
      const rec = fakeRecording();
      const { result } = await startInBackground(rec);
      const t = Date.now();
      act(() => {
        rec.emit({ firstSeq: 1, fixes: [hostFix(t + 1000)] });
      });
      rec.queueReplay({
        recordingId: RECORDING_ID,
        firstSeq: 2,
        fixes: [hostFix(t + 2000), hostFix(t + 3000)],
      });
      act(() => {
        rec.emit({ firstSeq: 3, fixes: [hostFix(t + 3000)] });
      });
      await settle();
      expect(rec.service.replay).toHaveBeenCalledWith(RECORDING_ID, 1);
      expect(result.current.liveDistance).toBe(200);
    });

    it('acknowledges fixes only after the checkpoint that holds them is saved', async () => {
      const { saveInProgress } = await import('@/utils/ride-storage');
      const rec = fakeRecording();
      await startInBackground(rec);
      const t = Date.now();
      act(() => {
        rec.emit({
          firstSeq: 1,
          fixes: [hostFix(t + 1000), hostFix(t + 2000)],
        });
      });
      expect(rec.service.acknowledge).not.toHaveBeenCalled();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      expect(saveInProgress).toHaveBeenCalledWith(
        expect.objectContaining({
          recordingId: RECORDING_ID,
          lastAppliedSeq: 2,
        }),
      );
      expect(rec.service.acknowledge).toHaveBeenCalledWith(RECORDING_ID, 2);
    });

    it('does not warn about a background gap while the host records', async () => {
      const onNotify = vi.fn();
      const rec = fakeRecording();
      const { result } = renderWith(rec.service, onNotify);
      await settle();
      act(() => {
        result.current.startRecording();
      });
      await settle();
      act(() => {
        rec.emit({ firstSeq: 1, fixes: [hostFix(Date.now())] });
      });
      vi.advanceTimersByTime(60_000);
      showPage();
      expect(onNotify).not.toHaveBeenCalledWith(
        'GPS paused while app was in background — gap in track',
      );
    });

    it('records from the watch when the host can only record in the foreground', async () => {
      const rec = fakeRecording({ mode: 'foreground' });
      const { result } = await startInBackground(rec);
      act(() => {
        simulatePosition(-85.3, 35.0);
      });
      vi.advanceTimersByTime(1000);
      act(() => {
        simulatePosition(-85.31, 35.0);
      });
      expect(result.current.liveDistance).toBe(100);
    });

    it('on load, turns a ride the app was killed during into crash recovery', async () => {
      const storage = await import('@/utils/ride-storage');
      const t = Date.now();
      vi.mocked(storage.loadInProgress).mockResolvedValue({
        startTime: t - 60_000,
        points: [hostFix(t - 50_000), hostFix(t - 49_000)],
        recordingId: 'killed-ride',
        lastAppliedSeq: 2,
      });
      const rec = fakeRecording({
        open: {
          recordingId: 'killed-ride',
          status: 'interrupted',
          mode: 'background',
          startedAt: t - 60_000,
          lastSeq: 4,
          ackedSeq: 2,
          pauses: [],
          isTruncated: false,
        },
      });
      // Stored by the host after the page's last checkpoint.
      rec.queueReplay({
        recordingId: 'killed-ride',
        firstSeq: 3,
        fixes: [hostFix(t - 48_000), hostFix(t - 47_000)],
      });
      const updates: Event[] = [];
      const onUpdate = (event: Event) => updates.push(event);
      window.addEventListener(MAP_EVENTS.RIDE_RECORDING_UPDATE, onUpdate);
      try {
        const { result } = renderWith(rec.service);
        await settle();

        expect(rec.service.replay).toHaveBeenCalledWith('killed-ride', 2);
        expect(result.current.isRecording).toBe(false);
        expect(result.current.hasRecovery).toBe(true);
        expect(updates).toEqual([]); // nothing drawn: no ride is on screen
        expect(storage.saveInProgress).toHaveBeenCalledWith(
          expect.objectContaining({
            recordingId: 'killed-ride',
            lastAppliedSeq: 4,
            points: expect.arrayContaining([
              expect.objectContaining({ timestamp: t - 47_000 }),
            ]),
          }),
        );
        expect(
          vi.mocked(storage.saveInProgress).mock.calls[0][0].points,
        ).toHaveLength(4);
        // The host's copy goes only after the page's is saved.
        expect(rec.service.stop).toHaveBeenCalledWith('killed-ride');
        expect(
          vi.mocked(storage.saveInProgress).mock.invocationCallOrder[0],
        ).toBeLessThan(rec.service.stop.mock.invocationCallOrder[0]);
      } finally {
        window.removeEventListener(MAP_EVENTS.RIDE_RECORDING_UPDATE, onUpdate);
      }
    });

    it('keeps the host copy of an interrupted ride when the page cannot save it', async () => {
      const storage = await import('@/utils/ride-storage');
      const t = Date.now();
      vi.mocked(storage.saveInProgress).mockRejectedValueOnce(
        new Error('quota'),
      );
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const rec = fakeRecording({
        open: {
          recordingId: 'killed-ride',
          status: 'interrupted',
          mode: 'background',
          startedAt: t - 60_000,
          lastSeq: 2,
          ackedSeq: 0,
          pauses: [],
          isTruncated: false,
        },
      });
      rec.queueReplay({
        recordingId: 'killed-ride',
        firstSeq: 1,
        fixes: [hostFix(t - 50_000), hostFix(t - 49_000)],
      });
      renderWith(rec.service);
      await settle();
      expect(rec.service.stop).not.toHaveBeenCalled();
    });

    it('passes manual pause boundaries to the host', async () => {
      const rec = fakeRecording();
      const { result } = await startInBackground(rec);
      act(() => {
        result.current.pauseRecording();
      });
      act(() => {
        result.current.resumeRecording();
      });
      expect(rec.service.pause).toHaveBeenCalledWith(
        RECORDING_ID,
        expect.any(Number),
      );
      expect(rec.service.resume).toHaveBeenCalledWith(
        RECORDING_ID,
        expect.any(Number),
      );
    });

    it('keeps host fixes captured before a pause that arrive after it', async () => {
      const rec = fakeRecording();
      const { result } = await startInBackground(rec);
      const t = Date.now();
      act(() => {
        rec.emit({ firstSeq: 1, fixes: [hostFix(t + 1000)] });
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000);
      });
      act(() => {
        result.current.pauseRecording(); // at t + 5000
      });
      act(() => {
        // A delayed batch: one fix from before the pause, one during it.
        rec.emit({
          firstSeq: 2,
          fixes: [hostFix(t + 2000), hostFix(t + 6000)],
        });
      });
      expect(result.current.liveDistance).toBe(100);
      expect(result.current.isPaused).toBe(true);
    });

    it('collects what the host still holds before saving, then stops the host', async () => {
      const { saveRide } = await import('@/utils/ride-storage');
      const rec = fakeRecording();
      const { result } = await startInBackground(rec);
      const t = Date.now();
      act(() => {
        rec.emit({ firstSeq: 1, fixes: [hostFix(t + 1000)] });
      });
      rec.queueReplay({
        recordingId: RECORDING_ID,
        firstSeq: 2,
        fixes: [hostFix(t + 2000), hostFix(t + 3000)],
      });
      await act(async () => {
        await result.current.stopRecording();
      });
      expect(rec.service.replay).toHaveBeenCalledWith(RECORDING_ID, 1);
      const saved = vi.mocked(saveRide).mock.calls[0][0];
      expect(saved.points).toHaveLength(3);
      expect(rec.service.stop).toHaveBeenCalledWith(RECORDING_ID);
      expect(rec.service.replay.mock.invocationCallOrder[0]).toBeLessThan(
        rec.service.stop.mock.invocationCallOrder[0],
      );
    });

    it('stops the host when a ride is too short to save', async () => {
      const rec = fakeRecording();
      const { result } = await startInBackground(rec);
      await act(async () => {
        await result.current.stopRecording();
      });
      expect(rec.service.stop).toHaveBeenCalledWith(RECORDING_ID);
    });

    it('on load, adopts a ride the host kept recording and replays what the page missed', async () => {
      const storage = await import('@/utils/ride-storage');
      const t = Date.now();
      vi.mocked(storage.loadInProgress).mockResolvedValue({
        startTime: t - 60_000,
        points: [
          { ...hostFix(t - 50_000), speed: 3 },
          { ...hostFix(t - 49_000), speed: 3 },
        ],
        pausedMs: 0,
        recordingId: 'host-ride',
        lastAppliedSeq: 2,
      });
      const rec = fakeRecording({
        open: {
          recordingId: 'host-ride',
          status: 'paused',
          mode: 'background',
          startedAt: t - 60_000,
          lastSeq: 4,
          ackedSeq: 1,
          pauses: [{ startedAt: t - 10_000, endedAt: null }],
          isTruncated: false,
        },
      });
      // Taken before the pause began; delivered only now.
      rec.queueReplay({
        recordingId: 'host-ride',
        firstSeq: 3,
        fixes: [hostFix(t - 48_000), hostFix(t - 47_000)],
      });
      const { result } = renderWith(rec.service);
      await settle();

      expect(rec.service.replay).toHaveBeenCalledWith('host-ride', 2);
      expect(result.current.isRecording).toBe(true);
      expect(result.current.isPaused).toBe(true);
      expect(result.current.hasRecovery).toBe(false);

      await act(async () => {
        await result.current.stopRecording();
      });
      const saved = vi.mocked(storage.saveRide).mock.calls[0][0];
      expect(saved.points).toHaveLength(4);
      expect(rec.service.stop).toHaveBeenCalledWith('host-ride');
    });

    it('on load, asks the host even before it has announced itself', async () => {
      const rec = fakeRecording({
        isBackgroundCapable: false,
        open: {
          recordingId: 'late-host-ride',
          status: 'recording',
          mode: 'background',
          startedAt: Date.now() - 60_000,
          lastSeq: 0,
          ackedSeq: 0,
          pauses: [],
          isTruncated: false,
        },
      });
      const { result } = renderWith(rec.service);
      await settle();
      expect(rec.service.sync).toHaveBeenCalled();
      expect(result.current.isRecording).toBe(true);
    });

    it('waits for the whole replay at Finish, however long it takes', async () => {
      const { saveRide } = await import('@/utils/ride-storage');
      const rec = fakeRecording();
      const { result } = await startInBackground(rec);
      const t = Date.now();
      let finishReplay!: () => void;
      rec.service.replay.mockImplementationOnce(
        (_recordingId: string, afterSeq: number) =>
          new Promise<number>((resolve) => {
            finishReplay = () => {
              rec.emit({
                firstSeq: afterSeq + 1,
                fixes: [hostFix(t + 1000), hostFix(t + 2000)],
              });
              resolve(afterSeq + 2);
            };
          }),
      );
      let stopping!: Promise<unknown>;
      act(() => {
        stopping = result.current.stopRecording();
      });
      // Well past any fixed timeout: Finish is still waiting.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000);
      });
      expect(rec.service.stop).not.toHaveBeenCalled();
      await act(async () => {
        finishReplay();
        await stopping;
      });
      expect(vi.mocked(saveRide).mock.calls[0][0].points).toHaveLength(2);
      expect(rec.service.stop).toHaveBeenCalledWith(RECORDING_ID);
    });

    it('adopts the ride the host kept recording when Record was tapped while the page was still asking', async () => {
      let answerSync!: (open: RecordingSnapshot | null) => void;
      const rec = fakeRecording();
      rec.service.sync.mockReturnValue(
        new Promise((resolve) => {
          answerSync = resolve;
        }),
      );
      const { result } = renderWith(rec.service);
      await settle();
      // Record, before the host has said what it is recording: not yet.
      act(() => {
        result.current.startRecording();
      });
      await settle();
      expect(result.current.isRecording).toBe(false);

      const t = Date.now();
      rec.queueReplay({
        recordingId: 'host-ride',
        firstSeq: 1,
        fixes: [hostFix(t - 2000), hostFix(t - 1000)],
      });
      answerSync({
        recordingId: 'host-ride',
        status: 'recording',
        mode: 'background',
        startedAt: t - 60_000,
        lastSeq: 2,
        ackedSeq: 0,
        pauses: [],
        isTruncated: false,
      });
      await settle();
      expect(rec.service.replay).toHaveBeenCalledWith('host-ride', 0);
      // The host was never told to discard its ride for a new one.
      expect(rec.service.start).not.toHaveBeenCalled();
      expect(result.current.isRecording).toBe(true);
      expect(result.current.liveDistance).toBe(100);

      await act(async () => {
        await result.current.stopRecording();
      });
      expect(rec.service.stop).toHaveBeenCalledExactlyOnceWith('host-ride');
      expect(vi.getTimerCount()).toBe(0);
    });

    it('lets Record start a ride once the host has said it has nothing open', async () => {
      let answerSync!: (open: RecordingSnapshot | null) => void;
      const rec = fakeRecording();
      rec.service.sync.mockReturnValue(
        new Promise((resolve) => {
          answerSync = resolve;
        }),
      );
      const { result } = renderWith(rec.service);
      await settle();
      expect(result.current.isRestored).toBe(false);
      act(() => {
        result.current.startRecording();
      });
      expect(result.current.isRecording).toBe(false);
      answerSync(null);
      await settle();
      expect(result.current.isRestored).toBe(true);
      act(() => {
        result.current.startRecording();
      });
      await settle();
      expect(rec.service.start).toHaveBeenCalledWith(
        RECORDING_ID,
        expect.any(Number),
      );
      expect(result.current.isRecording).toBe(true);
    });

    it('collects an interrupted ride before Record can overwrite its checkpoint', async () => {
      const storage = await import('@/utils/ride-storage');
      const t = Date.now();
      vi.mocked(storage.loadInProgress).mockResolvedValue({
        startTime: t - 60_000,
        points: [hostFix(t - 50_000), hostFix(t - 49_000)],
        recordingId: 'killed-ride',
        lastAppliedSeq: 2,
      });
      let answerSync!: (open: RecordingSnapshot | null) => void;
      const rec = fakeRecording();
      rec.service.sync.mockReturnValue(
        new Promise((resolve) => {
          answerSync = resolve;
        }),
      );
      const { result } = renderWith(rec.service);
      await settle();
      // Tapped while the page still waits to hear what the host holds.
      act(() => {
        result.current.startRecording();
      });
      rec.queueReplay({
        recordingId: 'killed-ride',
        firstSeq: 3,
        fixes: [hostFix(t - 48_000)],
      });
      answerSync({
        recordingId: 'killed-ride',
        status: 'interrupted',
        mode: 'background',
        startedAt: t - 60_000,
        lastSeq: 3,
        ackedSeq: 2,
        pauses: [],
        isTruncated: false,
      });
      // Past the first periodic checkpoint a started ride would write.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      expect(result.current.isRecording).toBe(false);
      expect(result.current.hasRecovery).toBe(true);
      const saves = vi.mocked(storage.saveInProgress).mock.calls;
      expect(saves).toHaveLength(1);
      expect(saves[0][0]).toMatchObject({
        recordingId: 'killed-ride',
        lastAppliedSeq: 3,
      });
      expect(saves[0][0].points).toHaveLength(3);
      expect(rec.service.stop).toHaveBeenCalledExactlyOnceWith('killed-ride');
      expect(rec.service.start).not.toHaveBeenCalled();
    });

    it('saves a continued ride under its new id before the host records it', async () => {
      const storage = await import('@/utils/ride-storage');
      const t = Date.now();
      vi.mocked(storage.loadInProgress).mockResolvedValue({
        startTime: t - 60_000,
        points: [hostFix(t - 50_000), hostFix(t - 49_000)],
        pausedMs: 5_000,
      });
      const rec = fakeRecording({ open: null });
      const { result } = renderWith(rec.service);
      await settle();
      await act(async () => {
        await result.current.continueRide();
      });
      await settle();
      const saves = vi.mocked(storage.saveInProgress);
      const firstSave = saves.mock.calls[0][0];
      expect(firstSave).toMatchObject({
        recordingId: RECORDING_ID,
        lastAppliedSeq: 0,
      });
      expect(firstSave.points).toHaveLength(2);
      // Paused before, plus the gap since the last point.
      expect(firstSave.pausedMs).toBeGreaterThanOrEqual(5_000 + 49_000);
      expect(rec.service.start).toHaveBeenCalledOnce();
      expect(saves.mock.invocationCallOrder[0]).toBeLessThan(
        rec.service.start.mock.invocationCallOrder[0],
      );
    });

    it('does not let a live batch during a replay skip the fixes the replay brings', async () => {
      const rec = fakeRecording();
      const { result } = await startInBackground(rec);
      const t = Date.now();
      let finishReplay!: (throughSeq: number) => void;
      rec.service.replay.mockReturnValue(
        new Promise((resolve) => {
          finishReplay = resolve;
        }),
      );
      act(() => {
        rec.emit({ firstSeq: 1, fixes: [hostFix(t + 1000)] });
        // 2 and 3 were lost: this asks for a replay.
        rec.emit({ firstSeq: 4, fixes: [hostFix(t + 4000)] });
        // A live fix the host sent before it took up the replay.
        rec.emit({ firstSeq: 5, fixes: [hostFix(t + 5000)] });
      });
      expect(rec.service.replay).toHaveBeenCalledWith(RECORDING_ID, 1);
      await act(async () => {
        rec.emit({
          firstSeq: 2,
          fixes: [2, 3, 4, 5].map((s) => hostFix(t + s * 1000)),
        });
        finishReplay(5);
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(result.current.liveDistance).toBe(400);
    });

    it('applies fixes past numbers the host reports it does not have', async () => {
      const rec = fakeRecording();
      const { result } = await startInBackground(rec);
      const t = Date.now();
      // The host no longer has 2 and 3: its replay starts at 4, and says so.
      rec.queueReplay({
        recordingId: RECORDING_ID,
        firstSeq: 4,
        afterSeq: 1,
        fixes: [hostFix(t + 4000), hostFix(t + 5000)],
      });
      act(() => {
        rec.emit({ firstSeq: 1, fixes: [hostFix(t + 1000)] });
        rec.emit({ firstSeq: 4, fixes: [hostFix(t + 4000)] });
      });
      await settle();
      expect(result.current.liveDistance).toBe(200);
    });

    it('ends a ride once when GPS fails while Finish waits for the host', async () => {
      const onNotify = vi.fn();
      const rec = fakeRecording();
      const { result } = renderWith(rec.service, onNotify);
      await settle();
      act(() => {
        result.current.startRecording();
      });
      await settle();
      const t = Date.now();
      act(() => {
        rec.emit({
          firstSeq: 1,
          fixes: [hostFix(t + 1000), hostFix(t + 2000)],
        });
      });
      let finishReplay!: (throughSeq: number) => void;
      rec.service.replay.mockReturnValue(
        new Promise((resolve) => {
          finishReplay = resolve;
        }),
      );
      const stops: Event[] = [];
      const handler = (event: Event) => stops.push(event);
      window.addEventListener(MAP_EVENTS.RIDE_RECORDING_STOP, handler);
      try {
        let stopping!: ReturnType<typeof result.current.stopRecording>;
        act(() => {
          stopping = result.current.stopRecording();
        });
        act(() => {
          errorCallback?.({ code: 1 } as GeolocationPositionError);
        });
        await act(async () => {
          rec.emit({ firstSeq: 3, fixes: [hostFix(t + 3000)] });
          finishReplay(3);
          await stopping;
        });
        expect(stops).toHaveLength(1);
        const saved = (await import('@/utils/ride-storage')).saveRide;
        expect(vi.mocked(saved).mock.calls[0][0].points).toHaveLength(3);
        expect(onNotify).toHaveBeenCalledWith('Ride saved!');
      } finally {
        window.removeEventListener(MAP_EVENTS.RIDE_RECORDING_STOP, handler);
      }
    });

    it('draws an adopted ride once the map is ready', async () => {
      const storage = await import('@/utils/ride-storage');
      const t = Date.now();
      vi.mocked(storage.loadInProgress).mockResolvedValue({
        startTime: t - 60_000,
        points: [hostFix(t - 50_000), hostFix(t - 49_000)],
        pausedMs: 0,
        recordingId: 'host-ride',
        lastAppliedSeq: 2,
      });
      const rec = fakeRecording({
        open: {
          recordingId: 'host-ride',
          status: 'recording',
          mode: 'background',
          startedAt: t - 60_000,
          lastSeq: 2,
          ackedSeq: 2,
          pauses: [],
          isTruncated: false,
        },
      });
      const updates: CustomEvent[] = [];
      const handler = (event: Event) => updates.push(event as CustomEvent);
      window.addEventListener(MAP_EVENTS.RIDE_RECORDING_UPDATE, handler);
      try {
        renderWith(rec.service);
        await settle();
        const drawnBefore = updates.length;
        act(() => {
          setMapReady();
        });
        expect(updates.length).toBe(drawnBefore + 1);
        expect(updates.at(-1)?.detail.segments.flat()).toHaveLength(2);
      } finally {
        clearMapReady();
        window.removeEventListener(MAP_EVENTS.RIDE_RECORDING_UPDATE, handler);
      }
    });

    it('keeps the host copy and the ride going when Finish cannot collect it', async () => {
      const { saveRide } = await import('@/utils/ride-storage');
      const onNotify = vi.fn();
      const rec = fakeRecording();
      const { result } = renderWith(rec.service, onNotify);
      await settle();
      act(() => {
        result.current.startRecording();
      });
      await settle();
      const t = Date.now();
      act(() => {
        rec.emit({ firstSeq: 1, fixes: [hostFix(t + 1000)] });
      });
      // The host went quiet: the rest of the ride is still on its disk.
      rec.service.replay.mockRejectedValueOnce(new Error('no answer'));
      let ride: unknown;
      await act(async () => {
        ride = await result.current.stopRecording();
      });
      expect(ride).toBeNull();
      expect(rec.service.stop).not.toHaveBeenCalled();
      expect(saveRide).not.toHaveBeenCalled();
      expect(result.current.isRecording).toBe(true);
      expect(onNotify).toHaveBeenLastCalledWith(
        "Couldn't collect the whole ride yet — try Finish again",
      );

      // Finish again, once the host answers.
      rec.queueReplay({
        recordingId: RECORDING_ID,
        firstSeq: 2,
        fixes: [hostFix(t + 2000), hostFix(t + 3000)],
      });
      await act(async () => {
        await result.current.stopRecording();
      });
      expect(vi.mocked(saveRide).mock.calls[0][0].points).toHaveLength(3);
      expect(rec.service.stop).toHaveBeenCalledExactlyOnceWith(RECORDING_ID);
    });

    it('never acknowledges past a replayed fix that did not arrive', async () => {
      const { saveInProgress } = await import('@/utils/ride-storage');
      const rec = fakeRecording();
      await startInBackground(rec);
      const t = Date.now();
      // Every replay loses its delivery of 2 and gets 3 through.
      rec.service.replay.mockImplementation(async () => {
        rec.emit({ firstSeq: 3, afterSeq: 2, fixes: [hostFix(t + 3000)] });
        return 3;
      });
      act(() => {
        rec.emit({ firstSeq: 1, fixes: [hostFix(t + 1000)] });
        rec.emit({ firstSeq: 3, fixes: [hostFix(t + 3000)] });
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      expect(rec.service.replay).toHaveBeenCalledWith(RECORDING_ID, 1);
      expect(vi.mocked(saveInProgress).mock.calls.at(-1)?.[0]).toMatchObject({
        lastAppliedSeq: 1,
      });
      expect(rec.service.acknowledge).toHaveBeenCalledWith(RECORDING_ID, 1);
      expect(rec.service.acknowledge).not.toHaveBeenCalledWith(RECORDING_ID, 3);
    });

    it('asks again for a replayed fix that did not arrive', async () => {
      const rec = fakeRecording();
      const { result } = await startInBackground(rec);
      const t = Date.now();
      rec.service.replay.mockImplementationOnce(async () => {
        rec.emit({ firstSeq: 3, afterSeq: 2, fixes: [hostFix(t + 3000)] });
        return 3;
      });
      rec.queueReplay({
        recordingId: RECORDING_ID,
        firstSeq: 2,
        afterSeq: 1,
        fixes: [hostFix(t + 2000), hostFix(t + 3000)],
      });
      act(() => {
        rec.emit({ firstSeq: 1, fixes: [hostFix(t + 1000)] });
        rec.emit({ firstSeq: 3, fixes: [hostFix(t + 3000)] });
      });
      await settle();
      expect(rec.service.replay.mock.calls).toEqual([
        [RECORDING_ID, 1],
        [RECORDING_ID, 1],
      ]);
      expect(result.current.liveDistance).toBe(200);
    });

    it('keeps the host copy when GPS fails and the ride cannot be saved', async () => {
      const storage = await import('@/utils/ride-storage');
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const rec = fakeRecording();
      const { result } = await startInBackground(rec);
      const t = Date.now();
      act(() => {
        rec.emit({
          firstSeq: 1,
          fixes: [hostFix(t + 1000), hostFix(t + 2000)],
        });
      });
      vi.mocked(storage.saveInProgress).mockRejectedValueOnce(
        new Error('quota'),
      );
      act(() => {
        errorCallback?.({ code: 1 } as GeolocationPositionError);
      });
      await settle();
      expect(storage.saveInProgress).toHaveBeenCalled();
      expect(rec.service.stop).not.toHaveBeenCalled();
      expect(result.current.isRecording).toBe(false);
    });

    it('stops the host after GPS fails only once the ride is saved', async () => {
      const storage = await import('@/utils/ride-storage');
      const rec = fakeRecording();
      const { result } = await startInBackground(rec);
      const t = Date.now();
      act(() => {
        rec.emit({
          firstSeq: 1,
          fixes: [hostFix(t + 1000), hostFix(t + 2000)],
        });
      });
      let finishSave!: () => void;
      vi.mocked(storage.saveInProgress).mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            finishSave = resolve;
          }),
      );
      act(() => {
        errorCallback?.({ code: 1 } as GeolocationPositionError);
      });
      await settle();
      expect(rec.service.stop).not.toHaveBeenCalled();
      await act(async () => {
        finishSave();
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(rec.service.stop).toHaveBeenCalledExactlyOnceWith(RECORDING_ID);
      expect(result.current.hasRecovery).toBe(true);
    });

    it('keeps the host copy when Finish can save the ride nowhere', async () => {
      const storage = await import('@/utils/ride-storage');
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const rec = fakeRecording();
      const { result } = await startInBackground(rec);
      const t = Date.now();
      act(() => {
        rec.emit({
          firstSeq: 1,
          fixes: [hostFix(t + 1000), hostFix(t + 2000)],
        });
      });
      vi.mocked(storage.saveInProgress).mockRejectedValueOnce(
        new Error('quota'),
      );
      vi.mocked(storage.saveRide).mockRejectedValueOnce(new Error('quota'));
      await act(async () => {
        await result.current.stopRecording();
      });
      expect(rec.service.stop).not.toHaveBeenCalled();
      expect(result.current.isRecording).toBe(false);
    });

    it('restores manual pauses the host kept while the page was gone', async () => {
      const storage = await import('@/utils/ride-storage');
      const t = Date.now();
      vi.mocked(storage.loadInProgress).mockResolvedValue({
        startTime: t - 60_000,
        points: [hostFix(t - 50_000), hostFix(t - 49_000)],
        // The first pause ended before this was saved and is counted.
        pausedMs: 3_000,
        savedAt: t - 48_500,
        recordingId: 'host-ride',
        lastAppliedSeq: 2,
      });
      const rec = fakeRecording({
        open: {
          recordingId: 'host-ride',
          status: 'recording',
          mode: 'background',
          startedAt: t - 60_000,
          lastSeq: 4,
          ackedSeq: 2,
          pauses: [
            { startedAt: t - 55_000, endedAt: t - 52_000 },
            // A short pause the page never checkpointed.
            { startedAt: t - 46_000, endedAt: t - 42_000 },
          ],
          isTruncated: false,
        },
      });
      rec.queueReplay({
        recordingId: 'host-ride',
        firstSeq: 3,
        fixes: [hostFix(t - 47_000), hostFix(t - 41_000)],
      });
      const { result } = renderWith(rec.service);
      await settle();
      // The checkpoint's points coincide; the replay adds one step before
      // the pause and none across it.
      expect(result.current.liveDistance).toBe(100);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      expect(
        vi.mocked(storage.saveInProgress).mock.calls.at(-1)?.[0].pausedMs,
      ).toBe(7_000);

      await act(async () => {
        await result.current.stopRecording();
      });
      const saved = vi.mocked(storage.saveRide).mock.calls[0][0];
      expect(saved.points.map((p) => Boolean(p.segmentStart))).toEqual([
        false,
        false,
        false,
        true,
      ]);
    });

    it('saves a ride under the id its checkpoint kept, so a retried Finish replaces it', async () => {
      const storage = await import('@/utils/ride-storage');
      const t = Date.now();
      // The last page finished this ride: the store committed it, but the
      // page died before hearing so and never stopped the host.
      vi.mocked(storage.loadInProgress).mockResolvedValue({
        startTime: t - 60_000,
        points: [hostFix(t - 50_000), hostFix(t - 49_000)],
        pausedMs: 0,
        rideId: 'first-save',
        recordingId: 'host-ride',
        lastAppliedSeq: 2,
      });
      const rec = fakeRecording({
        open: {
          recordingId: 'host-ride',
          status: 'recording',
          mode: 'background',
          startedAt: t - 60_000,
          lastSeq: 2,
          ackedSeq: 2,
          pauses: [],
          isTruncated: false,
        },
      });
      const { result } = renderWith(rec.service);
      await settle();
      let ride: { id: string } | null = null;
      await act(async () => {
        ride = await result.current.stopRecording();
      });
      expect(ride).toMatchObject({ id: 'first-save' });
      expect(vi.mocked(storage.saveRide).mock.calls[0][0].id).toBe(
        'first-save',
      );
    });

    it('keeps a new ride’s id in its checkpoints', async () => {
      const storage = await import('@/utils/ride-storage');
      const rec = fakeRecording();
      await startInBackground(rec);
      const t = Date.now();
      act(() => {
        rec.emit({ firstSeq: 1, fixes: [hostFix(t + 1000)] });
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      expect(vi.mocked(storage.saveInProgress).mock.calls[0][0]).toMatchObject({
        rideId: 'test-uuid',
      });
    });

    it('on load with nothing open on the host, offers recovery as before', async () => {
      const storage = await import('@/utils/ride-storage');
      vi.mocked(storage.loadInProgress).mockResolvedValue({
        startTime: Date.now() - 60_000,
        points: [hostFix(Date.now() - 50_000), hostFix(Date.now() - 49_000)],
        recordingId: 'gone',
        lastAppliedSeq: 2,
      });
      const rec = fakeRecording({ open: null });
      const { result } = renderWith(rec.service);
      await settle();
      expect(rec.service.sync).toHaveBeenCalled();
      expect(result.current.hasRecovery).toBe(true);
      expect(result.current.isRecording).toBe(false);
    });
  });
});

/** Let the recorder's load check settle: Record waits for it. */
async function settleLoadCheck() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}

/** A recorder on the default (browser) platform, ready to record. */
async function renderRestored(onNotify?: (message: string) => void) {
  const hook = renderHook(() => useRideRecording(onNotify));
  await settleLoadCheck();
  return hook;
}

/** The page comes back from the background. */
function showPage() {
  Object.defineProperty(document, 'visibilityState', {
    value: 'visible',
    configurable: true,
  });
  document.dispatchEvent(new Event('visibilitychange'));
}
