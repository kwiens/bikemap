import { describe, expect, it } from 'vitest';
import {
  ANDROID_CONFIRM_REJECT_API_LEVEL,
  hapticPattern,
} from './haptic-pattern';

const IOS = { os: 'ios' } as const;
const ANDROID_11 = {
  os: 'android',
  apiLevel: ANDROID_CONFIRM_REJECT_API_LEVEL,
} as const;
const ANDROID_10 = {
  os: 'android',
  apiLevel: ANDROID_CONFIRM_REJECT_API_LEVEL - 1,
} as const;

describe('hapticPattern', () => {
  it('uses the Taptic Engine generators on iOS', () => {
    expect(hapticPattern(IOS, 'selection')).toEqual({
      kind: 'impact',
      style: 'light',
    });
    expect(hapticPattern(IOS, 'success')).toEqual({
      kind: 'notification',
      type: 'success',
    });
    expect(hapticPattern(IOS, 'warning')).toEqual({
      kind: 'notification',
      type: 'warning',
    });
  });

  it('uses system haptic feedback, not the vibrator, on Android 11+', () => {
    expect(hapticPattern(ANDROID_11, 'selection')).toEqual({
      kind: 'android',
      type: 'context-click',
    });
    expect(hapticPattern(ANDROID_11, 'success')).toEqual({
      kind: 'android',
      type: 'confirm',
    });
    expect(hapticPattern(ANDROID_11, 'warning')).toEqual({
      kind: 'android',
      type: 'reject',
    });
  });

  it('falls back to the vibrator below Android 11, where CONFIRM and REJECT do not exist', () => {
    expect(hapticPattern(ANDROID_10, 'selection')).toEqual({
      kind: 'android',
      type: 'context-click',
    });
    expect(hapticPattern(ANDROID_10, 'success')).toEqual({
      kind: 'notification',
      type: 'success',
    });
    expect(hapticPattern(ANDROID_10, 'warning')).toEqual({
      kind: 'notification',
      type: 'warning',
    });
  });
});
