import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import type { KeepAwakeAdapter } from '../bridge/host';

// A tag of our own, so the hold cannot be released by another module using
// the default one (expo-dev-client holds the default tag in development).
const TAG = 'bikemap-map';

export const expoKeepAwake: KeepAwakeAdapter = {
  activate: () => activateKeepAwakeAsync(TAG),
  deactivate: () => {
    void deactivateKeepAwake(TAG).catch(() => {});
  },
};
