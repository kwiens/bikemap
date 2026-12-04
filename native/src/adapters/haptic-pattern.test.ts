import { describe, expect, it } from 'vitest';
import { hapticPattern } from './haptic-pattern';

describe('hapticPattern', () => {
  it('uses the Taptic Engine generators on iOS', () => {
    expect(hapticPattern('ios', 'selection')).toEqual({
      kind: 'impact',
      style: 'light',
    });
    expect(hapticPattern('ios', 'success')).toEqual({
      kind: 'notification',
      type: 'success',
    });
    expect(hapticPattern('ios', 'warning')).toEqual({
      kind: 'notification',
      type: 'warning',
    });
  });

  it('uses system haptic feedback, not the vibrator, on Android', () => {
    expect(hapticPattern('android', 'selection')).toEqual({
      kind: 'android',
      type: 'context-click',
    });
    expect(hapticPattern('android', 'success')).toEqual({
      kind: 'android',
      type: 'confirm',
    });
    expect(hapticPattern('android', 'warning')).toEqual({
      kind: 'android',
      type: 'reject',
    });
  });
});
