import { describe, expect, it } from 'vitest';
import { basemapRecoveryStep, basemapRetryDelayMs } from './basemap-recovery';

describe('basemapRecoveryStep', () => {
  const healthy = {
    hasFailed: false,
    isShowingOfflineStyle: false,
    isOnline: true,
    isVisible: true,
  };

  it('leaves a map that has its basemap alone', () => {
    expect(basemapRecoveryStep(healthy)).toBe('none');
    expect(basemapRecoveryStep({ ...healthy, isOnline: false })).toBe('none');
  });

  it('rebuilds a map whose first initialization failed', () => {
    const failed = { ...healthy, hasFailed: true };
    // The browser can report a network the whole time (the reported cold
    // launch), so no `online` event is needed.
    expect(basemapRecoveryStep(failed)).toBe('reinitialize');
    // Offline the rebuild lands on the offline style: trails on grey.
    expect(basemapRecoveryStep({ ...failed, isOnline: false })).toBe(
      'reinitialize',
    );
  });

  it('restores the basemap over the offline style once there is a network', () => {
    const offline = { ...healthy, isShowingOfflineStyle: true };
    expect(basemapRecoveryStep(offline)).toBe('restore-style');
    expect(basemapRecoveryStep({ ...offline, isOnline: false })).toBe('wait');
  });

  it('waits while the app is in the background', () => {
    expect(
      basemapRecoveryStep({ ...healthy, hasFailed: true, isVisible: false }),
    ).toBe('wait');
    expect(
      basemapRecoveryStep({
        ...healthy,
        isShowingOfflineStyle: true,
        isVisible: false,
      }),
    ).toBe('wait');
  });
});

describe('basemapRetryDelayMs', () => {
  it('backs off from five seconds to at most five minutes', () => {
    expect([0, 1, 2, 3].map(basemapRetryDelayMs)).toEqual([
      5_000, 10_000, 20_000, 40_000,
    ]);
    expect(basemapRetryDelayMs(6)).toBe(300_000);
    expect(basemapRetryDelayMs(1_000)).toBe(300_000);
  });
});
