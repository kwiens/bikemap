// expo-location behind the bridge host's LocationAdapter: a foreground watch
// per page request, and single fixes.
//
// Foreground only: the map marker and a ride the host cannot record in the
// background. Recording with the screen off is the location task's
// (`recording-task.ts`, `background-location.ts`).

import * as Location from 'expo-location';
import type {
  PositionError,
  PositionFix,
  PositionOptions,
} from '@bikemap/platform/types';
import type { LocationAdapter, Stop } from '../bridge/host';
import { toFix } from './location-fix';
import { requestForegroundLocationPermission } from './location-permission';

function positionError(
  code: PositionError['code'],
  message: string,
): PositionError {
  return { code, message };
}

function accuracyFor(options: PositionOptions): Location.Accuracy {
  return options.highAccuracy === false
    ? Location.Accuracy.Balanced
    : Location.Accuracy.BestForNavigation;
}

async function ensureForegroundPermission(): Promise<void> {
  if (!(await requestForegroundLocationPermission())) {
    throw positionError('permission-denied', 'Location permission denied');
  }
  if (!(await Location.hasServicesEnabledAsync())) {
    throw positionError('unavailable', 'Location services are off');
  }
}

/** Reject with a `timeout` PositionError if `work` takes longer than the
 *  page's GPS budget. No budget means wait as long as the platform does. */
function withinBudget<T>(
  work: Promise<T>,
  timeoutMs: number | undefined,
): Promise<T> {
  if (timeoutMs === undefined) return work;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(positionError('timeout', 'Timed out waiting for a fix')),
      timeoutMs,
    );
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * Why a running stream ended. Both platforms report it as a bare string, so
 * the one distinction the page needs — permission taken away, or the service
 * failing — is read back from the permission itself.
 */
async function streamError(reason: string): Promise<PositionError> {
  try {
    const { status } = await Location.getForegroundPermissionsAsync();
    if (status !== 'granted') {
      return positionError('permission-denied', 'Location permission revoked');
    }
  } catch {
    // Fall through: the stream still ended.
  }
  return positionError('unavailable', reason || 'Location updates stopped');
}

export const expoLocation: LocationAdapter = {
  async watch(options, onFix, onError): Promise<Stop> {
    await ensureForegroundPermission();
    // The error handler can run before `watchPositionAsync` has resolved
    // with the subscription it needs to remove.
    let subscription: Location.LocationSubscription | null = null;
    let hasEnded = false;
    subscription = await Location.watchPositionAsync(
      {
        accuracy: accuracyFor(options),
        // Every fix: the page smooths and auto-pauses on its own.
        timeInterval: 1000,
        distanceInterval: 0,
        // Android would otherwise ask the rider to switch on Wi-Fi and
        // cell positioning, and fail the watch if they decline — though GPS
        // alone is what a ride needs.
        mayShowUserSettingsDialog: false,
      },
      (location) => {
        if (!hasEnded) onFix(toFix(location));
      },
      (reason) => {
        // Without a handler expo-location drops the error and the stream
        // simply goes quiet (on iOS it has already been torn down).
        if (hasEnded) return;
        hasEnded = true;
        subscription?.remove();
        void streamError(reason).then(onError);
      },
    );
    if (hasEnded) subscription.remove();
    return () => {
      hasEnded = true;
      subscription?.remove();
    };
  },

  async getCurrent(options): Promise<PositionFix> {
    await ensureForegroundPermission();
    if (options.maximumAgeMs) {
      const cached = await Location.getLastKnownPositionAsync({
        maxAge: options.maximumAgeMs,
      });
      if (cached) return toFix(cached);
    }
    const location = await withinBudget(
      Location.getCurrentPositionAsync({
        accuracy: accuracyFor(options),
        mayShowUserSettingsDialog: false,
      }),
      options.timeoutMs,
    );
    return toFix(location);
  },
};
