// The one lock screen for background recordings: the journal's progress,
// drawn by this platform's display (`lock-screen-display.tsx` on Android,
// `lock-screen-display.ios.tsx` on iOS). The bridge host and the location
// task share it; logic and throttling are in `src/recording/lock-screen.ts`.

import { createLockScreen } from '../recording/lock-screen';
import { rideJournal } from './journal-files';
import { lockScreenDisplay } from './lock-screen-display';

export const lockScreen = createLockScreen(lockScreenDisplay, (now) =>
  rideJournal.progress(now),
);
