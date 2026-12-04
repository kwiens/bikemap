// What the lock screen shows of a background recording, and when to tell
// the OS again. Pure; the Android notification and the iOS Live Activity
// that draw it are in `src/adapters/lock-screen.ts`.
//
// The clock is never pushed second by second. Both platforms draw a
// running timer from a start time on their own (Android's notification
// chronometer, SwiftUI's `Text(timerInterval:)`), so an update is needed only
// when that start time moves (a pause begins or ends) or the distance
// changes, and the distance can wait a few seconds.

import {
  METERS_PER_MILE,
  type RideProgress,
  type RideProgressStatus,
} from '@bikemap/platform/ride-totals';

/** Distance changes are shown at most this often. A pause or a resume is
 *  shown at once. */
export const LOCK_SCREEN_REFRESH_MS = 15_000;

/** Shown again at least this often, even with nothing new: a Live Activity
 *  is marked stale (`LOCK_SCREEN_STALE_MS`) unless it hears from the app, so
 *  one left behind by a killed app stops looking live. */
export const LOCK_SCREEN_HEARTBEAT_MS = 5 * 60_000;
export const LOCK_SCREEN_STALE_MS = 3 * LOCK_SCREEN_HEARTBEAT_MS;

/** After the display could not show the ride (no notification to rewrite,
 *  no Live Activity to start from the background), wait this long before
 *  trying again with the same status, rather than on every fix. */
export const LOCK_SCREEN_RETRY_MS = 5000;

/** A running clock whose start moved by at least this much is redrawn. */
const CLOCK_SHIFT_MS = 1000;

export interface LockScreenRide {
  status: RideProgressStatus;
  /** While moving, the clock reads `now - clockStartedAt`; it moves on
   *  every pause, so it is only drawn as a running timer while moving. */
  clockStartedAt: number;
  /** Riding time, frozen while paused. */
  elapsedText: string;
  distanceText: string;
}

export function lockScreenRide(
  progress: RideProgress,
  now: number,
): LockScreenRide {
  return {
    status: progress.status,
    clockStartedAt: now - progress.elapsedMs,
    elapsedText: formatElapsed(progress.elapsedMs),
    // Miles, as the page shows them (`formatDistance`, src/utils/format.ts).
    distanceText: `${(progress.distanceMeters / METERS_PER_MILE).toFixed(1)} mi`,
  };
}

export interface ShownRide {
  ride: LockScreenRide;
  shownAt: number;
}

/** Where the ride is drawn: the Android notification, the iOS Live
 *  Activity (`src/adapters/lock-screen-display*.tsx`). */
export interface LockScreenDisplay {
  /** False when there was nothing to draw on yet (the service's
   *  notification is not up); the next refresh tries again. */
  show(ride: LockScreenRide, now: number): boolean;
  clear(): void;
}

export interface LockScreen {
  /** Draw the open recording if it changed enough (`shouldRefresh`); take
   *  the display down when nothing is recording. Cheap to call per fix. */
  refresh(now: number): void;
  /** Take it down: the recording stopped or can no longer be running. */
  clear(): void;
}

/** The lock screen for whatever `progress` reports. Holds only what was last
 *  shown, so a new JavaScript context simply shows again at once. */
export function createLockScreen(
  display: LockScreenDisplay,
  progress: (now: number) => RideProgress | null,
): LockScreen {
  let shown: ShownRide | null = null;
  let failed: ShownRide | null = null;
  // Clear once per recording, not on every call with nothing open.
  let isCleared = false;

  function clear(): void {
    shown = null;
    failed = null;
    if (isCleared) return;
    isCleared = true;
    display.clear();
  }

  return {
    refresh(now) {
      const current = progress(now);
      if (!current) return clear();
      const ride = lockScreenRide(current, now);
      if (!shouldRefresh(shown, ride, now)) return;
      if (
        failed &&
        failed.ride.status === ride.status &&
        now - failed.shownAt < LOCK_SCREEN_RETRY_MS
      ) {
        return;
      }
      if (display.show(ride, now)) {
        shown = { ride, shownAt: now };
        failed = null;
        isCleared = false;
      } else {
        failed = { ride, shownAt: now };
      }
    },
    clear() {
      isCleared = false;
      clear();
    },
  };
}

/**
 * Whether `next` should replace what the lock screen shows. Yes for the
 * first, for a change of status, for a running clock whose start moved (a
 * pause that began and ended between two refreshes, as in one deferred
 * batch of fixes), for a different distance once the refresh interval has
 * passed, and for the heartbeat. A clock that simply runs on needs nothing.
 */
export function shouldRefresh(
  shown: ShownRide | null,
  next: LockScreenRide,
  now: number,
): boolean {
  if (!shown) return true;
  if (shown.ride.status !== next.status) return true;
  if (
    next.status === 'moving' &&
    Math.abs(next.clockStartedAt - shown.ride.clockStartedAt) >= CLOCK_SHIFT_MS
  ) {
    return true;
  }
  const age = now - shown.shownAt;
  if (age >= LOCK_SCREEN_HEARTBEAT_MS) return true;
  if (shown.ride.distanceText === next.distanceText) return false;
  return age >= LOCK_SCREEN_REFRESH_MS;
}

/** What the iOS Live Activity is given: JSON, at most 4 KB with its
 *  attributes (ActivityKit's limit). */
export interface RideActivityProps {
  label: string;
  isMoving: boolean;
  clockStartedAt: number;
  elapsedText: string;
  distanceText: string;
}

const ACTIVITY_LABELS: Record<RideProgressStatus, string> = {
  moving: 'Recording',
  'auto-paused': 'Auto-paused',
  paused: 'Paused',
};

export function rideActivityProps(ride: LockScreenRide): RideActivityProps {
  return {
    label: ACTIVITY_LABELS[ride.status],
    isMoving: ride.status === 'moving',
    clockStartedAt: ride.clockStartedAt,
    elapsedText: ride.elapsedText,
    distanceText: ride.distanceText,
  };
}

export interface NotificationText {
  title: string;
  body: string;
  /** Draw a running clock from this time, or none (paused). */
  clockStartedAt: number | null;
}

/** The Android notification: a running chronometer while moving, the
 *  frozen time in the text while paused. */
export function notificationText(
  ride: LockScreenRide,
  siteName: string,
): NotificationText {
  switch (ride.status) {
    case 'moving':
      return {
        title: 'Recording your ride',
        body: ride.distanceText,
        clockStartedAt: ride.clockStartedAt,
      };
    case 'auto-paused':
      return {
        title: 'Ride auto-paused',
        body: `${ride.distanceText} · ${ride.elapsedText}`,
        clockStartedAt: null,
      };
    case 'paused':
      return {
        title: 'Ride paused',
        body: `${ride.distanceText} · ${ride.elapsedText} · Open ${siteName} to resume or finish.`,
        clockStartedAt: null,
      };
  }
}

/** h:mm:ss, or m:ss under an hour. */
export function formatElapsed(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const ss = String(seconds).padStart(2, '0');
  if (hours === 0) return `${minutes}:${ss}`;
  return `${hours}:${String(minutes).padStart(2, '0')}:${ss}`;
}
