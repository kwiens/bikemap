import {
  AndroidHaptics,
  ImpactFeedbackStyle,
  NotificationFeedbackType,
  impactAsync,
  notificationAsync,
  performAndroidHapticsAsync,
} from 'expo-haptics';
import { Platform } from 'react-native';
import type { HapticsAdapter } from '../bridge/host';
import {
  hapticPattern,
  type HapticDevice,
  type HapticPattern,
} from './haptic-pattern';

export const expoHaptics: HapticsAdapter = {
  play(effect) {
    const pattern = hapticPattern(device(), effect);
    switch (pattern.kind) {
      case 'impact':
        return impactAsync(ImpactFeedbackStyle.Light);
      case 'notification':
        return notificationAsync(
          pattern.type === 'success'
            ? NotificationFeedbackType.Success
            : NotificationFeedbackType.Warning,
        );
      case 'android':
        return performAndroidHapticsAsync(ANDROID[pattern.type]);
    }
  },
};

function device(): HapticDevice {
  // On Android `Platform.Version` is the API level.
  return Platform.OS === 'android'
    ? { os: 'android', apiLevel: Number(Platform.Version) }
    : { os: 'ios' };
}

const ANDROID: Record<
  Extract<HapticPattern, { kind: 'android' }>['type'],
  AndroidHaptics
> = {
  'context-click': AndroidHaptics.Context_Click,
  confirm: AndroidHaptics.Confirm,
  reject: AndroidHaptics.Reject,
};
