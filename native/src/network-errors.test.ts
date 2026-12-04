import { describe, expect, it } from 'vitest';
import { isCancelledLoad, isOfflineError } from './network-errors';

describe('isOfflineError', () => {
  it('recognises each platform by its own codes', () => {
    expect(isOfflineError('ios', -1009)).toBe(true);
    expect(isOfflineError('android', -2)).toBe(true);
    // The same number means something else on the other platform.
    expect(isOfflineError('android', -1009)).toBe(false);
    expect(isOfflineError('ios', -2)).toBe(false);
  });

  it('leaves real failures to the error screen', () => {
    // Android: too many redirects, too many requests.
    expect(isOfflineError('android', -9)).toBe(false);
    expect(isOfflineError('android', -15)).toBe(false);
    // iOS: bad URL.
    expect(isOfflineError('ios', -1000)).toBe(false);
  });

  it('reads a service worker that could not answer a navigation as offline', () => {
    // First launch with no signal: the worker has no saved page.
    expect(isOfflineError('ios', 0, 'WebKitServiceWorker')).toBe(true);
    expect(isOfflineError('android', -1)).toBe(true);
    // Code 0 from anywhere else is not that.
    expect(isOfflineError('ios', 0, 'WebKitErrorDomain')).toBe(false);
    expect(isOfflineError('ios', 0)).toBe(false);
  });
});

describe('isCancelledLoad', () => {
  it('is the iOS code for a navigation the app cancelled itself', () => {
    expect(isCancelledLoad('ios', -999)).toBe(true);
    expect(isCancelledLoad('android', -999)).toBe(false);
    expect(isCancelledLoad('ios', -1009)).toBe(false);
  });
});
