import type { HapticsService } from '../types';

/**
 * Browsers get none. `navigator.vibrate` exists only on Android, buzzes
 * rather than taps, and a web page that vibrates is not what a rider expects
 * from a website; the installed app plays them natively instead.
 */
export function createWebHaptics(): HapticsService {
  return {
    isSupported: () => false,
    play: () => {},
  };
}
