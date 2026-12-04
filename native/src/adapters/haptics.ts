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
import { hapticPattern, type HapticPattern } from './haptic-pattern';

const ANDROID: Record<
  Extract<HapticPattern, { kind: 'android' }>['type'],
  AndroidHaptics
> = {
  'context-click': AndroidHaptics.Context_Click,
  confirm: AndroidHaptics.Confirm,
  reject: AndroidHaptics.Reject,
};

export const expoHaptics: HapticsAdapter = {
  play(effect) {
    const pattern = hapticPattern(
      Platform.OS === 'android' ? 'android' : 'ios',
      effect,
    );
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
