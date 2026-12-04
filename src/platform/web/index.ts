import { createPositionWatch } from '../position-watch';
import type { PlatformServices } from '../types';
import { createWebFileImport } from './file-import';
import { createWebGeolocation } from './geolocation';
import { createWebHaptics } from './haptics';
import { createWebHeading } from './heading';
import { createWebKeepAwake } from './keep-awake';
import { createWebRecording } from './recording';
import { createWebRides } from './rides';
import { createWebShare } from './share';

/** The browser implementation: what the public site and the PWA run on. */
export function createWebPlatform(): PlatformServices {
  const geolocation = createWebGeolocation();
  return {
    kind: 'web',
    geolocation,
    positions: createPositionWatch(geolocation),
    keepAwake: createWebKeepAwake(),
    heading: createWebHeading(),
    share: createWebShare(),
    haptics: createWebHaptics(),
    recording: createWebRecording(),
    rides: createWebRides(),
    fileImport: createWebFileImport(),
  };
}
