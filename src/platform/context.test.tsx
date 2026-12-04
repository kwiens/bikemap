/** @vitest-environment jsdom */

import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PROTOCOL_VERSION } from './native/protocol';

interface HostGlobals {
  ReactNativeWebView?: { postMessage: (data: string) => void };
  __bikemapNative?: Record<string, unknown>;
}

const hostWindow = window as unknown as HostGlobals;

afterEach(() => {
  cleanup();
  delete hostWindow.ReactNativeWebView;
  delete hostWindow.__bikemapNative;
});

describe('usePlatform detection', () => {
  it('uses a late host without replacing services captured during render', async () => {
    vi.resetModules();
    const { usePlatform } = await import('./context');
    const { result, rerender } = renderHook(() => usePlatform());
    const services = result.current;
    const positions = services.positions;
    expect(services.kind).toBe('web');
    services.geolocation.isSupported();

    const postMessage = vi.fn();
    hostWindow.ReactNativeWebView = { postMessage };
    hostWindow.__bikemapNative = {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: { geolocation: true, keepAwake: true, heading: true },
    };
    rerender();
    expect(result.current).toBe(services);
    expect(result.current.kind).toBe('native');
    const stop = positions.subscribe(vi.fn());
    expect(JSON.parse(postMessage.mock.calls[0][0]).type).toBe(
      'geolocation/watch',
    );
    stop();
    expect(JSON.parse(postMessage.mock.calls[1][0]).type).toBe(
      'geolocation/clearWatch',
    );
  });

  it('delivers host fixes to a handler registered before the host announced itself', async () => {
    vi.resetModules();
    const { usePlatform } = await import('./context');
    const { result } = renderHook(() => usePlatform());
    const handler = vi.fn();
    const stop = result.current.recording.onFixes(handler);

    hostWindow.ReactNativeWebView = { postMessage: vi.fn() };
    hostWindow.__bikemapNative = {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {
        geolocation: true,
        keepAwake: true,
        heading: true,
        backgroundRecording: true,
      },
    };
    expect(result.current.recording.isBackgroundCapable()).toBe(true);
    const batch = {
      recordingId: 'ride-1',
      firstSeq: 1,
      fixes: [
        {
          lng: -85.3,
          lat: 35,
          accuracy: 5,
          altitude: null,
          altitudeAccuracy: null,
          speed: 3,
          heading: null,
          timestamp: 1000,
        },
      ],
    };
    (hostWindow.__bikemapNative?.receive as (data: string) => void)(
      JSON.stringify({
        source: 'bikemap',
        v: PROTOCOL_VERSION,
        type: 'recording/fixes',
        ...batch,
      }),
    );
    expect(handler).toHaveBeenCalledWith(batch);
    stop();
  });

  it('waits for a host that announces itself after the page asks what it is recording', async () => {
    vi.resetModules();
    vi.useFakeTimers();
    try {
      const { usePlatform } = await import('./context');
      const { result } = renderHook(() => usePlatform());
      const postMessage = vi.fn();
      hostWindow.ReactNativeWebView = { postMessage };
      const syncing = result.current.recording.sync();

      await vi.advanceTimersByTimeAsync(200);
      expect(postMessage).not.toHaveBeenCalled();
      hostWindow.__bikemapNative = {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {
          geolocation: true,
          keepAwake: true,
          heading: true,
          backgroundRecording: true,
        },
      };
      await vi.advanceTimersByTimeAsync(100);
      expect(JSON.parse(postMessage.mock.calls[0][0]).type).toBe(
        'recording/sync',
      );
      await vi.advanceTimersByTimeAsync(60_000);
      await expect(syncing).resolves.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('waits for an announcement once, not on every call', async () => {
    vi.resetModules();
    vi.useFakeTimers();
    try {
      const { usePlatform } = await import('./context');
      const { result } = renderHook(() => usePlatform());
      // An app on another protocol version: inside a shell, never announced.
      hostWindow.ReactNativeWebView = { postMessage: vi.fn() };
      hostWindow.__bikemapNative = { protocolVersion: PROTOCOL_VERSION + 1 };
      const first = result.current.recording.sync();
      await vi.advanceTimersByTimeAsync(2100);
      await expect(first).resolves.toBeNull();

      let isSettled = false;
      void result.current.recording.sync().then(() => {
        isSettled = true;
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(isSettled).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('asks a host that announces itself late for the saved rides', async () => {
    vi.resetModules();
    vi.useFakeTimers();
    try {
      const { usePlatform } = await import('./context');
      const { result } = renderHook(() => usePlatform());
      const postMessage = vi.fn();
      hostWindow.ReactNativeWebView = { postMessage };
      const listing = result.current.rides.list();

      await vi.advanceTimersByTimeAsync(200);
      expect(postMessage).not.toHaveBeenCalled();
      hostWindow.__bikemapNative = {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {
          geolocation: true,
          keepAwake: true,
          heading: true,
          rides: true,
        },
      };
      await vi.advanceTimersByTimeAsync(100);
      const sent = JSON.parse(postMessage.mock.calls[0][0]);
      expect(sent.type).toBe('rides/list');
      const receive = hostWindow.__bikemapNative.receive as (
        data: string,
      ) => void;
      receive(
        JSON.stringify({
          source: 'bikemap',
          v: PROTOCOL_VERSION,
          type: 'rides/listed',
          requestId: sent.requestId,
          rides: [],
          deletedIds: [],
        }),
      );
      await vi.advanceTimersByTimeAsync(0);
      // jsdom has no IndexedDB, so the mirror reads as empty.
      await expect(listing).resolves.toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps a running browser session on the same backend after a late announcement', async () => {
    vi.resetModules();
    const watchPosition = vi.fn(() => 42);
    const clearWatch = vi.fn();
    vi.stubGlobal('navigator', { geolocation: { watchPosition, clearWatch } });
    try {
      const { usePlatform } = await import('./context');
      const { result } = renderHook(() => usePlatform());
      const stop = result.current.positions.subscribe(vi.fn());
      const postMessage = vi.fn();
      hostWindow.ReactNativeWebView = { postMessage };
      hostWindow.__bikemapNative = {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { geolocation: true, keepAwake: true, heading: true },
      };
      expect(result.current.kind).toBe('web');
      const stopSecond = result.current.positions.subscribe(vi.fn());
      stop();
      stopSecond();
      expect(watchPosition).toHaveBeenCalledTimes(1);
      expect(clearWatch).toHaveBeenCalledWith(42);
      expect(postMessage).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each([
    { version: undefined, kind: 'web' },
    { version: PROTOCOL_VERSION, kind: 'native' },
    { version: PROTOCOL_VERSION + 1, kind: 'web' },
  ])('uses $kind for host version $version', async ({ version, kind }) => {
    vi.resetModules();
    if (version !== undefined) {
      hostWindow.ReactNativeWebView = { postMessage: vi.fn() };
      hostWindow.__bikemapNative = {
        protocolVersion: version,
        capabilities: { geolocation: true, keepAwake: true, heading: true },
      };
    }
    const { usePlatform } = await import('./context');
    const { result, rerender } = renderHook(() => usePlatform());
    expect(result.current.kind).toBe(kind);
    const services = result.current;
    rerender();
    expect(result.current).toBe(services);
  });
});
