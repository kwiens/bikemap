// Android: time and distance in the notification that expo-location's
// foreground service already shows while a ride records. The service owns
// the notification and removes it when recording stops; this only rewrites
// its text, through the local module in `modules/ride-notification`.
//
// iOS uses `lock-screen-display.ios.tsx`. This file is `.tsx`, with no JSX,
// on purpose: Metro tries every platform suffix of one extension before the
// next extension, so a `.ts` here would beat the iOS file's `.ios.tsx`.

import { requireOptionalNativeModule } from 'expo';
import {
  notificationText,
  type LockScreenDisplay,
} from '../recording/lock-screen';
import { site } from '../site';
import { RECORDING_TASK } from './recording-task-name';

interface RideNotificationModule {
  update(
    channelSuffix: string,
    title: string,
    body: string,
    clockStartedAt: number | null,
  ): boolean;
}

// Optional: a JavaScript update can reach a build without the module (it
// is native code, so only a new build adds it), and iOS never has it.
const native =
  requireOptionalNativeModule<RideNotificationModule>('RideNotification');

export const lockScreenDisplay: LockScreenDisplay = {
  show(ride) {
    if (!native) return true; // nothing to do, and nothing to retry
    const text = notificationText(ride, site.name);
    return native.update(
      `:${RECORDING_TASK}`,
      text.title,
      text.body,
      text.clockStartedAt,
    );
  },
  clear() {
    // Stopping the location task stops the service, which removes its
    // notification. Posting anything here could only leave a stray one.
  },
};
