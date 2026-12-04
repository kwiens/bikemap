// What each of the page's haptic effects feels like, per platform. Pure, so
// it is tested without a device; `haptics.ts` hands the answer to
// expo-haptics. The values are expo-haptics' own enum values.
import type { HapticEffect } from '@bikemap/platform/types';

/**
 * iOS gets the Taptic Engine's own generators. Android gets
 * `performHapticFeedback` constants rather than the `Vibrator` simulations
 * of the iOS calls, which expo-haptics recommends against: they feel like a
 * buzz, and they ignore the system's touch-feedback setting. `CONFIRM` and
 * `REJECT` only exist from Android 11, and expo-haptics rejects them below
 * that, so older phones fall back to the vibrator rather than to nothing.
 */
export function hapticPattern(
  device: HapticDevice,
  effect: HapticEffect,
): HapticPattern {
  if (device.os === 'android') {
    if (effect === 'selection') {
      return { kind: 'android', type: 'context-click' };
    }
    if (device.apiLevel >= ANDROID_CONFIRM_REJECT_API_LEVEL) {
      return {
        kind: 'android',
        type: effect === 'success' ? 'confirm' : 'reject',
      };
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

/** Android 11 (R) added `HapticFeedbackConstants.CONFIRM` and `REJECT`. */
export const ANDROID_CONFIRM_REJECT_API_LEVEL = 30;

export type HapticDevice = { os: 'ios' } | { os: 'android'; apiLevel: number };

export type HapticPattern =
  | { kind: 'impact'; style: 'light' }
  | { kind: 'notification'; type: 'success' | 'warning' }
  | { kind: 'android'; type: 'context-click' | 'confirm' | 'reject' };
