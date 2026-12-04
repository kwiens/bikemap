// What each of the page's haptic effects feels like, per platform. Pure, so
// it is tested without a device; `haptics.ts` hands the answer to
// expo-haptics. The values are expo-haptics' own enum values.
import type { HapticEffect } from '@bikemap/platform/types';

export type HapticPattern =
  | { kind: 'impact'; style: 'light' }
  | { kind: 'notification'; type: 'success' | 'warning' }
  | { kind: 'android'; type: 'context-click' | 'confirm' | 'reject' };

/**
 * iOS gets the Taptic Engine's own generators. Android gets
 * `performHapticFeedback` constants rather than the `Vibrator` simulations
 * of the iOS calls, which expo-haptics recommends against: they feel like a
 * buzz, and they ignore the system's touch-feedback setting.
 */
export function hapticPattern(
  os: 'ios' | 'android',
  effect: HapticEffect,
): HapticPattern {
  if (os === 'android') {
    switch (effect) {
      case 'selection':
        return { kind: 'android', type: 'context-click' };
      case 'success':
        return { kind: 'android', type: 'confirm' };
      case 'warning':
        return { kind: 'android', type: 'reject' };
    }
  }
  switch (effect) {
    case 'selection':
      return { kind: 'impact', style: 'light' };
    case 'success':
      return { kind: 'notification', type: 'success' };
    case 'warning':
      return { kind: 'notification', type: 'warning' };
  }
}
