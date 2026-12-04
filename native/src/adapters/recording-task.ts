// The background location task. Imported first thing from index.ts:
// TaskManager delivers only to tasks defined at module load, and on a
// launch it may re-register a task that was running before, ahead of any
// component mounting. (Without "Always" the OS does not relaunch a killed
// app for locations; the bridge host marks such a ride interrupted.)
//
// It stores the fixes, then refreshes the lock screen's time and distance
// from the journal (throttled there). It never talks to the WebView; the
// bridge host hears about the fixes through the journal and streams them to
// the page when there is one to stream to.

import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';
import { shouldKeepRecording } from '../recording/journal';
import { rideJournal } from './journal-files';
import { toFix } from './location-fix';
import { lockScreen } from './lock-screen';
import { RECORDING_TASK } from './recording-task-name';

export { RECORDING_TASK };

interface LocationTaskData {
  locations: Location.LocationObject[];
}

TaskManager.defineTask<LocationTaskData>(
  RECORDING_TASK,
  async ({ data, error }) => {
    if (error) {
      // Reported per delivery (iOS: a transient Core Location failure). The
      // task stays registered and later deliveries carry on.
      console.warn('[recording] Location task error', error.message);
      return;
    }
    try {
      rideJournal.append((data?.locations ?? []).map(toFix));
    } catch (storageError) {
      console.warn('[recording] Could not store fixes', storageError);
    }
    try {
      // Also runs for deliveries inside a manual pause, which store nothing
      // but keep "Paused" and its frozen time current.
      lockScreen.refresh(Date.now());
    } catch (lockScreenError) {
      console.warn(
        '[recording] Could not update the lock screen',
        lockScreenError,
      );
    }
    if (!shouldKeepRecording(rideJournal)) {
      await Location.stopLocationUpdatesAsync(RECORDING_TASK).catch(() => {});
    }
  },
);
