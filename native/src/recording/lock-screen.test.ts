import { describe, expect, it } from 'vitest';
import type { RideProgress } from '@bikemap/platform/ride-totals';
import {
  createLockScreen,
  formatElapsed,
  LOCK_SCREEN_HEARTBEAT_MS,
  LOCK_SCREEN_REFRESH_MS,
  LOCK_SCREEN_RETRY_MS,
  lockScreenRide,
  notificationText,
  rideActivityProps,
  shouldRefresh,
  type LockScreenRide,
} from './lock-screen';

const NOW = 5_000_000;

function ride(overrides: Partial<LockScreenRide> = {}): LockScreenRide {
  return {
    status: 'moving',
    clockStartedAt: NOW - 60_000,
    elapsedText: '1:00',
    distanceText: '0.3 mi',
    ...overrides,
  };
}

describe('lockScreenRide', () => {
  it('puts the clock start where a running timer reads the riding time', () => {
    expect(
      lockScreenRide(
        { status: 'moving', elapsedMs: 3_725_000, distanceMeters: 16_093.44 },
        NOW,
      ),
    ).toEqual({
      status: 'moving',
      clockStartedAt: NOW - 3_725_000,
      elapsedText: '1:02:05',
      distanceText: '10.0 mi',
    });
  });
});

describe('shouldRefresh', () => {
  it('always shows the first', () => {
    expect(shouldRefresh(null, ride(), NOW)).toBe(true);
  });

  it('shows a pause or a resume at once', () => {
    const shown = { ride: ride(), shownAt: NOW - 1000 };
    expect(shouldRefresh(shown, ride({ status: 'auto-paused' }), NOW)).toBe(
      true,
    );
  });

  it('holds a new distance until the interval has passed', () => {
    const next = ride({ distanceText: '0.4 mi' });
    const recent = { ride: ride(), shownAt: NOW - 1000 };
    const old = { ride: ride(), shownAt: NOW - LOCK_SCREEN_REFRESH_MS };
    expect(shouldRefresh(recent, next, NOW)).toBe(false);
    expect(shouldRefresh(old, next, NOW)).toBe(true);
  });

  it('redraws a running clock whose start moved, as after a whole pause in one batch', () => {
    const shown = { ride: ride(), shownAt: NOW - 1000 };
    // A deferred batch held a 60 s stop and the ride on: still moving, same
    // distance, but the clock now starts a minute later.
    const later = ride({ clockStartedAt: NOW - 60_000 + 60_000 });
    expect(shouldRefresh(shown, later, NOW)).toBe(true);
    const jitter = ride({ clockStartedAt: NOW - 60_000 + 999 });
    expect(shouldRefresh(shown, jitter, NOW)).toBe(false);
  });

  it('leaves a moving clock alone, but for the heartbeat', () => {
    const next = ride({ elapsedText: '9:00' });
    const recent = { ride: ride(), shownAt: NOW - 10 * LOCK_SCREEN_REFRESH_MS };
    expect(shouldRefresh(recent, next, NOW)).toBe(false);
    const old = { ride: ride(), shownAt: NOW - LOCK_SCREEN_HEARTBEAT_MS };
    expect(shouldRefresh(old, next, NOW)).toBe(true);
  });
});

describe('rideActivityProps', () => {
  it('labels the status and runs the timer only while moving', () => {
    expect(rideActivityProps(ride())).toEqual({
      label: 'Recording',
      isMoving: true,
      clockStartedAt: NOW - 60_000,
      elapsedText: '1:00',
      distanceText: '0.3 mi',
    });
    expect(rideActivityProps(ride({ status: 'auto-paused' }))).toMatchObject({
      label: 'Auto-paused',
      isMoving: false,
    });
  });

  it('stays far inside the 4 KB ActivityKit allows', () => {
    const long = ride({
      elapsedText: '9999:59:59',
      distanceText: '99999.9 mi',
    });
    expect(JSON.stringify(rideActivityProps(long)).length).toBeLessThan(512);
  });
});

describe('notificationText', () => {
  it('runs the chronometer only while moving', () => {
    expect(notificationText(ride(), 'Bike Chatt')).toEqual({
      title: 'Recording your ride',
      body: '0.3 mi',
      clockStartedAt: NOW - 60_000,
    });
    expect(notificationText(ride({ status: 'paused' }), 'Bike Chatt')).toEqual({
      title: 'Ride paused',
      body: '0.3 mi · 1:00 · Open Bike Chatt to resume or finish.',
      clockStartedAt: null,
    });
    expect(
      notificationText(ride({ status: 'auto-paused' }), 'Bike Chatt')
        .clockStartedAt,
    ).toBeNull();
  });
});

describe('formatElapsed', () => {
  it('formats minutes and hours', () => {
    expect(formatElapsed(0)).toBe('0:00');
    expect(formatElapsed(59_999)).toBe('0:59');
    expect(formatElapsed(61_000)).toBe('1:01');
    expect(formatElapsed(36_000_000)).toBe('10:00:00');
  });
});

describe('createLockScreen', () => {
  function setup() {
    const calls: string[] = [];
    let progress: RideProgress | null = {
      status: 'moving',
      elapsedMs: 0,
      distanceMeters: 0,
    };
    let isReady = true;
    const lockScreen = createLockScreen(
      {
        show(ride) {
          calls.push(`show ${ride.status} ${ride.distanceText}`);
          return isReady;
        },
        clear() {
          calls.push('clear');
        },
      },
      // A moving clock runs: its riding time follows `now`.
      (now) =>
        progress?.status === 'moving'
          ? { ...progress, elapsedMs: now - NOW }
          : progress,
    );
    return {
      lockScreen,
      calls,
      set(next: RideProgress | null) {
        progress = next;
      },
      setReady(ready: boolean) {
        isReady = ready;
      },
    };
  }

  it('shows at once, then only what passes the throttle', () => {
    const { lockScreen, calls, set } = setup();
    lockScreen.refresh(NOW);
    lockScreen.refresh(NOW + 1000);
    set({ status: 'moving', elapsedMs: 2000, distanceMeters: 1609 });
    lockScreen.refresh(NOW + 2000);
    lockScreen.refresh(NOW + LOCK_SCREEN_REFRESH_MS);
    set({ status: 'paused', elapsedMs: 2000, distanceMeters: 1609 });
    lockScreen.refresh(NOW + LOCK_SCREEN_REFRESH_MS + 1);
    expect(calls).toEqual([
      'show moving 0.0 mi',
      'show moving 1.0 mi',
      'show paused 1.0 mi',
    ]);
  });

  it('tries again while the display is not ready, but not on every fix', () => {
    const { lockScreen, calls, set, setReady } = setup();
    setReady(false);
    lockScreen.refresh(NOW);
    lockScreen.refresh(NOW + 1000);
    lockScreen.refresh(NOW + LOCK_SCREEN_RETRY_MS - 1);
    expect(calls).toEqual(['show moving 0.0 mi']);
    // A pause is worth trying at once.
    set({ status: 'paused', elapsedMs: 0, distanceMeters: 0 });
    lockScreen.refresh(NOW + LOCK_SCREEN_RETRY_MS - 1);
    set({ status: 'moving', elapsedMs: 0, distanceMeters: 0 });
    setReady(true);
    lockScreen.refresh(NOW + 2 * LOCK_SCREEN_RETRY_MS);
    lockScreen.refresh(NOW + 2 * LOCK_SCREEN_RETRY_MS + 1000);
    expect(calls).toEqual([
      'show moving 0.0 mi',
      'show paused 0.0 mi',
      'show moving 0.0 mi',
    ]);
  });

  it('backs off when a shown ride can no longer be updated', () => {
    const { lockScreen, calls, set, setReady } = setup();
    lockScreen.refresh(NOW);
    setReady(false); // the rider dismissed the notification
    set({ status: 'moving', elapsedMs: 0, distanceMeters: 1609 });
    for (let s = 15; s < 25; s += 1) lockScreen.refresh(NOW + s * 1000);
    expect(calls).toEqual([
      'show moving 0.0 mi',
      'show moving 1.0 mi', // at 15 s
      'show moving 1.0 mi', // at 20 s
    ]);
  });

  it('clears once when the recording ends, and shows a new one at once', () => {
    const { lockScreen, calls, set } = setup();
    lockScreen.refresh(NOW);
    set(null);
    lockScreen.refresh(NOW + 1000);
    lockScreen.refresh(NOW + 2000);
    set({ status: 'moving', elapsedMs: 0, distanceMeters: 0 });
    lockScreen.refresh(NOW + 3000);
    expect(calls).toEqual([
      'show moving 0.0 mi',
      'clear',
      'show moving 0.0 mi',
    ]);
  });

  it('always clears when told to', () => {
    const { lockScreen, calls } = setup();
    lockScreen.clear();
    lockScreen.clear();
    expect(calls).toEqual(['clear', 'clear']);
  });
});
