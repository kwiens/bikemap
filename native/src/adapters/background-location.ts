// expo-location's background updates behind the recording controller's
// adapter: the permission sequence, and starting and stopping the task.
//
// The legacy `startLocationUpdatesAsync` rather than `expo-location/next`:
// next's `LocationUpdatesHandle.start()` throws on Android without the
// background permission, which this app does not ask for. The legacy call
// with a `foregroundService` option needs only "while using" (expo-location's
// LocationModule checks the background permission only without one), takes
// the notification in the same call, and is the documented, non-preview API
// in SDK 58.

import * as Location from 'expo-location';
import { PermissionsAndroid, Platform } from 'react-native';
import type { BackgroundLocationAdapter } from '../recording/controller';
import { site } from '../site';
import { requestForegroundLocationPermission } from './location-permission';
import { RECORDING_TASK } from './recording-task-name';

async function requestPermission(): Promise<boolean> {
  // "While using" only, shared with the page's own GPS requests. A ride is
  // started from the foreground, which is all the `location` background mode
  // (iOS) and the foreground service (Android) need to keep it going with
  // the screen off; "Always" would only let the OS relaunch a killed app,
  // and both stores review it.
  if (!(await requestForegroundLocationPermission())) return false;
  await requestNotificationPermission();
  return true;
}

/**
 * Android 13+ hides a foreground service's notification until the app may
 * post notifications. The recording runs either way, but the notification
 * is how the rider sees that it is (and gets back to the ride), so ask once,
 * here, rather than at launch. The answer changes nothing else.
 */
async function requestNotificationPermission(): Promise<void> {
  if (Platform.OS !== 'android' || Platform.Version < 33) return;
  try {
    await PermissionsAndroid.request(
      PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS,
    );
  } catch {
    // Not fatal: see above.
  }
}

export const expoBackgroundLocation: BackgroundLocationAdapter = {
  requestPermission,

  async start() {
    await Location.startLocationUpdatesAsync(RECORDING_TASK, {
      accuracy: Location.Accuracy.BestForNavigation,
      // Every fix, as the foreground watch gets: the page smooths and
      // auto-pauses on its own.
      timeInterval: 1000,
      distanceInterval: 0,
      // iOS: a ride, and never let Core Location decide the rider stopped.
      activityType: Location.ActivityType.Fitness,
      pausesUpdatesAutomatically: false,
      showsBackgroundLocationIndicator: true,
      // Android: the foreground service that keeps updates unthrottled,
      // with the notification the OS requires for it.
      foregroundService: {
        notificationTitle: 'Recording your ride',
        notificationBody: `Open ${site.name} to pause or finish.`,
        // The service, not the screen, keeps the ride going: closing the
        // app's last activity must not end it while the process lives.
        killServiceOnDestroy: false,
      },
    });
  },

  async stop() {
    if (await Location.hasStartedLocationUpdatesAsync(RECORDING_TASK)) {
      await Location.stopLocationUpdatesAsync(RECORDING_TASK);
    }
  },

  isStarted() {
    return Location.hasStartedLocationUpdatesAsync(RECORDING_TASK);
  },
};
