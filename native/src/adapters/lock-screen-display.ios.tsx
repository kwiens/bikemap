// iOS: a Live Activity on the lock screen and in the Dynamic Island, through
// expo-widgets (its config plugin adds the widget extension target that
// draws it; README "Lock screen while recording"). The layout is in
// `ride-activity-layout.tsx`.
//
// Android uses `lock-screen-display.tsx`.

import { requireOptionalNativeModule } from 'expo';
import type { LiveActivity, LiveActivityFactory } from 'expo-widgets';
import { AppState } from 'react-native';
import {
  LOCK_SCREEN_STALE_MS,
  rideActivityProps,
  type LockScreenDisplay,
  type RideActivityProps,
} from '../recording/lock-screen';

export const lockScreenDisplay: LockScreenDisplay = {
  show(ride, now) {
    const props = rideActivityProps(ride);
    const staleDate = new Date(now + LOCK_SCREEN_STALE_MS);
    const factory = rideActivities();
    if (!factory) return true; // nothing to do, and nothing to retry
    try {
      // One that survived a reload of the app's JavaScript.
      activity ??= factory.getInstances()[0] ?? null;
      if (!activity) {
        // ActivityKit starts an activity only for an app in the foreground
        // ('inactive' included: a permission alert is up), which is where
        // every ride starts.
        if (AppState.currentState === 'background') return false;
        activity = factory.start(props, undefined, staleDate);
        return true;
      }
      activity.update(props, staleDate).catch((error: unknown) => {
        // Ended by the rider or the system: look again next time.
        activity = null;
        warn(error);
      });
    } catch (error) {
      // The rider turned Live Activities off for the app, or the system
      // refused one. Counted as shown: the next change tries again, not
      // every fix.
      warn(error);
    }
    return true;
  },

  clear() {
    activity = null;
    const factory = rideActivities();
    if (!factory) return;
    try {
      for (const instance of factory.getInstances()) {
        instance.end('immediate').catch(warn);
      }
    } catch (error) {
      warn(error);
    }
  },
};

let activity: LiveActivity<RideActivityProps> | null = null;
let factory: LiveActivityFactory<RideActivityProps> | null | undefined;

/**
 * The Live Activity type, made on first use. Not at import: this module is
 * loaded by the location task from `index.ts`'s first import, and both
 * expo-widgets and @expo/ui (which the layout uses) load their native
 * modules on import, throwing in a binary built without them (a development
 * build from before they were added). That would take the whole app down
 * at launch. Null when either module is missing.
 */
function rideActivities(): LiveActivityFactory<RideActivityProps> | null {
  if (factory !== undefined) return factory;
  factory = null;
  if (
    !requireOptionalNativeModule('ExpoWidgets') ||
    !requireOptionalNativeModule('ExpoUI')
  ) {
    return factory;
  }
  try {
    // Synchronous imports on first use, for the reason above.
    const { createLiveActivity } =
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      require('expo-widgets') as typeof import('expo-widgets');
    const { RideActivity } =
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      require('./ride-activity-layout') as typeof import('./ride-activity-layout');
    // The name only has to match this call; a Live Activity takes no
    // `widgets[]` entry in the plugin config.
    factory = createLiveActivity('RideActivity', RideActivity);
  } catch (error) {
    warn(error);
  }
  return factory;
}

function warn(error: unknown): void {
  console.warn('[recording] Live Activity', error);
}
