/** @vitest-environment jsdom */

import { describe, it, expect, vi, afterEach } from 'vitest';
import type { PositionFix, RecordedFixBatch } from '../types';
import { PROTOCOL_VERSION, type HostCommand, type PageEvent } from './protocol';
import { createNativePlatform } from './services';
import type { BridgeTransport } from './transport';

// The browser's IndexedDB store, which an app without `rides` keeps using.
const idb = vi.hoisted(() => ({
  getRideSummaries: vi.fn(async () => [{ id: 'kept-in-idb' }]),
  loadRide: vi.fn(async () => null),
  saveRide: vi.fn(async () => {}),
  renameRide: vi.fn(async () => {}),
  deleteRide: vi.fn(async () => {}),
  getStorageUsage: vi.fn(async () => ({ usedKB: 0, totalKB: 0 })),
}));
vi.mock('@/utils/ride-storage', () => idb);

const FIX: PositionFix = {
  lng: -121.3,
  lat: 44.05,
  accuracy: 4,
  altitude: 1100,
  altitudeAccuracy: 3,
  speed: 5,
  heading: 270,
  timestamp: 42,
};

function fakeTransport() {
  const sent: HostCommand[] = [];
  const handlers = new Set<(event: PageEvent) => void>();
  const transport: BridgeTransport = {
    send: (command) => sent.push(command),
    onEvent: (handler) => {
      handlers.add(handler);
      return () => handlers.delete(handler);
    },
  };
  return {
    transport,
    sent,
    emit(event: PageEvent) {
      for (const handler of handlers) handler(event);
    },
  };
}

const ALL = {
  protocolVersion: PROTOCOL_VERSION,
  capabilities: {
    geolocation: true,
    keepAwake: true,
    heading: true,
    share: true,
  },
};

describe('createNativePlatform', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('routes a position watch over the bridge and clears it on unsubscribe', () => {
    const bridge = fakeTransport();
    const platform = createNativePlatform(ALL, bridge.transport);
    const fixes: PositionFix[] = [];
    const errors: string[] = [];
    const stop = platform.positions.subscribe(
      (fix) => fixes.push(fix),
      (error) => errors.push(error.code),
    );

    expect(bridge.sent[0]).toMatchObject({
      type: 'geolocation/watch',
      watchId: 1,
    });
    bridge.emit({ type: 'geolocation/fix', watchId: 1, fix: FIX });
    bridge.emit({ type: 'geolocation/fix', watchId: 2, fix: FIX }); // not ours
    bridge.emit({
      type: 'geolocation/error',
      watchId: 1,
      error: { code: 'permission-denied', message: '' },
    });
    expect(fixes).toEqual([FIX]);
    expect(errors).toEqual(['permission-denied']);

    stop();
    expect(bridge.sent.at(-1)).toEqual({
      type: 'geolocation/clearWatch',
      watchId: 1,
    });
  });

  it('answers getCurrentPosition from the matching response and times out otherwise', async () => {
    vi.useFakeTimers();
    const bridge = fakeTransport();
    const platform = createNativePlatform(ALL, bridge.transport);

    const first = platform.positions.requestFix({ maximumAgeMs: 60_000 });
    expect(bridge.sent[0]).toMatchObject({
      type: 'geolocation/getCurrent',
      requestId: 1,
      options: { maximumAgeMs: 60_000 },
    });
    bridge.emit({ type: 'geolocation/current', requestId: 1, fix: FIX });
    await expect(first).resolves.toEqual(FIX);

    const second = platform.positions.requestFix();
    bridge.emit({
      type: 'geolocation/currentError',
      requestId: 2,
      error: { code: 'unavailable', message: 'no provider' },
    });
    await expect(second).rejects.toMatchObject({ code: 'unavailable' });

    // The page waits the GPS budget plus bridge slack, so a host answering
    // right at its own deadline still counts.
    const third = platform.positions.requestFix({ timeoutMs: 1_000 });
    vi.advanceTimersByTime(1_000);
    bridge.emit({ type: 'geolocation/current', requestId: 3, fix: FIX });
    await expect(third).resolves.toEqual(FIX);

    const fourth = platform.positions.requestFix({ timeoutMs: 1_000 });
    vi.advanceTimersByTime(3_000);
    await expect(fourth).rejects.toMatchObject({ code: 'timeout' });
  });

  it('counts keep-awake holders so the host sees one acquire and one release', () => {
    const bridge = fakeTransport();
    const platform = createNativePlatform(ALL, bridge.transport);
    const releaseA = platform.keepAwake.acquire();
    const releaseB = platform.keepAwake.acquire();
    releaseA();
    releaseA();
    expect(bridge.sent).toEqual([{ type: 'keepAwake/acquire' }]);
    releaseB();
    expect(bridge.sent).toEqual([
      { type: 'keepAwake/acquire' },
      { type: 'keepAwake/release' },
    ]);
  });

  it('asks the host for compass permission and streams readings while watched', async () => {
    const bridge = fakeTransport();
    const platform = createNativePlatform(ALL, bridge.transport);

    const permission = platform.heading.requestPermission();
    expect(bridge.sent[0]).toEqual({
      type: 'heading/requestPermission',
      requestId: 1,
    });
    bridge.emit({ type: 'heading/permission', requestId: 1, granted: true });
    await expect(permission).resolves.toBe(true);

    const readings: number[] = [];
    const stop = platform.heading.watchHeading((deg) => readings.push(deg));
    expect(bridge.sent.at(-1)).toEqual({ type: 'heading/watch' });
    bridge.emit({ type: 'heading/reading', headingDegrees: 33 });
    stop();
    bridge.emit({ type: 'heading/reading', headingDegrees: 34 });
    expect(readings).toEqual([33]);
    expect(bridge.sent.at(-1)).toEqual({ type: 'heading/clearWatch' });
  });

  it('sends files and links to the share sheet and settles on the result', async () => {
    const bridge = fakeTransport();
    const platform = createNativePlatform(ALL, bridge.transport);

    const file = platform.share.exportFile({
      filename: 'ride.gpx',
      mimeType: 'application/gpx+xml',
      content: '<gpx/>',
    });
    expect(bridge.sent[0]).toEqual({
      type: 'share/file',
      requestId: 1,
      filename: 'ride.gpx',
      mimeType: 'application/gpx+xml',
      content: '<gpx/>',
    });
    bridge.emit({ type: 'share/result', requestId: 1, ok: true });
    await expect(file).resolves.toBe('shared');

    const link = platform.share.shareLink('https://bikechatt.com/?trail=x');
    expect(bridge.sent[1]).toEqual({
      type: 'share/link',
      requestId: 2,
      url: 'https://bikechatt.com/?trail=x',
    });
    bridge.emit({ type: 'share/result', requestId: 2, ok: false });
    await expect(link).resolves.toBe('failed');
  });

  it('reports bridge send failures and removes the result listener', async () => {
    const bridge = fakeTransport();
    const stop = vi.fn();
    vi.spyOn(bridge.transport, 'onEvent').mockReturnValue(stop);
    vi.spyOn(bridge.transport, 'send').mockImplementation(() => {
      throw new Error('host channel closed');
    });
    const platform = createNativePlatform(ALL, bridge.transport);
    await expect(
      platform.share.exportFile({
        filename: 'ride.gpx',
        mimeType: 'application/gpx+xml',
        content: '<gpx/>',
      }),
    ).resolves.toBe('failed');
    await expect(
      platform.share.shareLink('https://bikechatt.com'),
    ).resolves.toBe('failed');
    expect(stop).toHaveBeenCalledTimes(2);
  });

  it('keeps the browser implementation for capabilities the host does not claim', () => {
    const bridge = fakeTransport();
    const platform = createNativePlatform(
      {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { geolocation: true, keepAwake: false, heading: false },
      },
      bridge.transport,
    );
    expect(platform.kind).toBe('native');

    // Web keep-awake and heading never touch the bridge...
    platform.keepAwake.acquire()();
    platform.heading.watchHeading(() => {})();
    expect(bridge.sent).toEqual([]);
    // ...while geolocation does.
    platform.positions.subscribe(() => {})();
    expect(bridge.sent.map((command) => command.type)).toEqual([
      'geolocation/watch',
      'geolocation/clearWatch',
    ]);
  });
  it('plays haptics over the bridge only for a host that claims them', () => {
    const bridge = fakeTransport();
    const withHaptics = createNativePlatform(
      { ...ALL, capabilities: { ...ALL.capabilities, haptics: true } },
      bridge.transport,
    );
    withHaptics.haptics.play('selection');
    expect(bridge.sent).toEqual([
      { type: 'haptics/play', effect: 'selection' },
    ]);

    const older = fakeTransport();
    const withoutHaptics = createNativePlatform(ALL, older.transport);
    withoutHaptics.haptics.play('success');
    expect(older.sent).toEqual([]);
  });

  it('loses a haptic quietly when the channel is gone', () => {
    const platform = createNativePlatform(
      { ...ALL, capabilities: { ...ALL.capabilities, haptics: true } },
      {
        send: () => {
          throw new Error('The native bridge is unavailable.');
        },
        onEvent: () => () => {},
      },
    );
    expect(() => platform.haptics.play('warning')).not.toThrow();
  });
});

describe('native recording service', () => {
  const RECORDING = {
    protocolVersion: PROTOCOL_VERSION,
    capabilities: { ...ALL.capabilities, backgroundRecording: true },
  };
  const SNAPSHOT = {
    recordingId: 'ride-1',
    status: 'recording' as const,
    mode: 'background' as const,
    startedAt: 1000,
    lastSeq: 0,
    ackedSeq: 0,
    pauses: [],
    isTruncated: false,
  };

  afterEach(() => {
    vi.useRealTimers();
  });

  it('is the web no-op for a host without the capability', async () => {
    const bridge = fakeTransport();
    const platform = createNativePlatform(ALL, bridge.transport);
    expect(platform.recording.isBackgroundCapable()).toBe(false);
    await expect(platform.recording.start('ride-1', 1000)).resolves.toBe(
      'foreground',
    );
    await expect(platform.recording.sync()).resolves.toBeNull();
    platform.recording.stop('ride-1');
    expect(bridge.sent).toEqual([]);
  });

  it('starts a recording and resolves with the mode the host gave', async () => {
    const bridge = fakeTransport();
    const { recording } = createNativePlatform(RECORDING, bridge.transport);
    expect(recording.isBackgroundCapable()).toBe(true);
    const mode = recording.start('ride-1', 1000);
    expect(bridge.sent).toEqual([
      {
        type: 'recording/start',
        requestId: 1,
        recordingId: 'ride-1',
        startedAt: 1000,
      },
    ]);
    // Someone else's answer is not ours.
    bridge.emit({ type: 'recording/state', requestId: 9, recording: SNAPSHOT });
    bridge.emit({ type: 'recording/state', requestId: 1, recording: SNAPSHOT });
    await expect(mode).resolves.toBe('background');
  });

  it('records in the foreground when the host answers with nothing', async () => {
    const bridge = fakeTransport();
    const { recording } = createNativePlatform(RECORDING, bridge.transport);
    const mode = recording.start('ride-1', 1000);
    bridge.emit({ type: 'recording/state', requestId: 1, recording: null });
    await expect(mode).resolves.toBe('foreground');
  });

  it('sends lifecycle commands without waiting for answers', () => {
    const bridge = fakeTransport();
    const { recording } = createNativePlatform(RECORDING, bridge.transport);
    recording.pause('ride-1', 5);
    recording.resume('ride-1', 6);
    recording.acknowledge('ride-1', 3);
    recording.stop('ride-1');
    expect(bridge.sent).toEqual([
      { type: 'recording/pause', recordingId: 'ride-1', at: 5 },
      { type: 'recording/resume', recordingId: 'ride-1', at: 6 },
      { type: 'recording/ack', recordingId: 'ride-1', throughSeq: 3 },
      { type: 'recording/stop', recordingId: 'ride-1' },
    ]);
  });

  it('syncs, and gives up on a host that never answers', async () => {
    vi.useFakeTimers();
    const bridge = fakeTransport();
    const { recording } = createNativePlatform(RECORDING, bridge.transport);
    const first = recording.sync();
    bridge.emit({ type: 'recording/state', requestId: 1, recording: SNAPSHOT });
    await expect(first).resolves.toEqual(SNAPSHOT);
    const second = recording.sync();
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(second).resolves.toBeNull();
  });

  it('gives up on a replay only when the host goes quiet, not mid-backlog', async () => {
    vi.useFakeTimers();
    const bridge = fakeTransport();
    const { recording } = createNativePlatform(RECORDING, bridge.transport);
    const replayed = recording.replay('ride-1', 0);
    let isSettled = false;
    void replayed.then(
      () => {
        isSettled = true;
      },
      () => {
        isSettled = true;
      },
    );
    // Ten batches, 10 s apart: 100 s in all, never 15 s without progress.
    for (let seq = 1; seq <= 10; seq++) {
      await vi.advanceTimersByTimeAsync(10_000);
      bridge.emit({
        type: 'recording/fixes',
        recordingId: 'ride-1',
        firstSeq: seq,
        fixes: [FIX],
      });
    }
    // Someone else's batch is not progress for this replay.
    expect(isSettled).toBe(false);
    bridge.emit({
      type: 'recording/fixes',
      recordingId: 'other',
      firstSeq: 1,
      fixes: [FIX],
    });
    const failure = expect(replayed).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(15_000);
    // Rejected, not null: null says the host has nothing left, and Finish
    // would then delete what it still holds.
    await failure;
  });

  it('delivers replayed batches before resolving with the last sequence number', async () => {
    const bridge = fakeTransport();
    const { recording } = createNativePlatform(RECORDING, bridge.transport);
    const batches: RecordedFixBatch[] = [];
    recording.onFixes((batch) => batches.push(batch));
    const replayed = recording.replay('ride-1', 2);
    expect(bridge.sent[0]).toEqual({
      type: 'recording/replay',
      requestId: 1,
      recordingId: 'ride-1',
      afterSeq: 2,
    });
    bridge.emit({
      type: 'recording/fixes',
      recordingId: 'ride-1',
      firstSeq: 3,
      fixes: [FIX],
    });
    bridge.emit({
      type: 'recording/fixes',
      recordingId: 'ride-1',
      firstSeq: 5,
      afterSeq: 3,
      fixes: [FIX],
    });
    bridge.emit({
      type: 'recording/replayed',
      requestId: 1,
      recordingId: 'ride-1',
      throughSeq: 5,
      isOpen: true,
    });
    await expect(replayed).resolves.toBe(5);
    expect(batches).toEqual([
      { recordingId: 'ride-1', firstSeq: 3, fixes: [FIX] },
      { recordingId: 'ride-1', firstSeq: 5, afterSeq: 3, fixes: [FIX] },
    ]);

    const gone = recording.replay('ride-1', 5);
    bridge.emit({
      type: 'recording/replayed',
      requestId: 2,
      recordingId: 'ride-1',
      throughSeq: 3,
      isOpen: false,
    });
    await expect(gone).resolves.toBeNull();
  });

  it('settles requests when the bridge is gone', async () => {
    const { recording } = createNativePlatform(RECORDING, {
      send: () => {
        throw new Error('no bridge');
      },
      onEvent: () => () => {},
    });
    await expect(recording.start('ride-1', 1)).resolves.toBe('foreground');
    await expect(recording.sync()).resolves.toBeNull();
    await expect(recording.replay('ride-1', 0)).rejects.toThrow();
    expect(() => recording.stop('ride-1')).not.toThrow();
  });
});

describe('saved rides', () => {
  const RIDE = {
    id: 'r1',
    name: 'Ride',
    startTime: 1,
    endTime: 2,
    points: [],
    stats: {
      distance: 0,
      elapsedTime: 0,
      movingTime: 0,
      avgSpeed: 0,
      maxSpeed: 0,
      elevationGain: 0,
      elevationLoss: 0,
      elevationMin: 0,
      elevationMax: 0,
    },
    bounds: [0, 0, 0, 0] as [number, number, number, number],
  };

  it('stay in IndexedDB with an app build that lacks the capability', async () => {
    for (const capabilities of [
      ALL.capabilities,
      { ...ALL.capabilities, backgroundRecording: true },
      { ...ALL.capabilities, rides: false },
    ]) {
      const bridge = fakeTransport();
      const { rides } = createNativePlatform(
        { protocolVersion: PROTOCOL_VERSION, capabilities },
        bridge.transport,
      );
      await expect(rides.list()).resolves.toEqual([{ id: 'kept-in-idb' }]);
      await rides.save(RIDE);
      await rides.rename('r1', 'x');
      await rides.delete('r1');
      expect(idb.saveRide).toHaveBeenLastCalledWith(RIDE);
      expect(idb.renameRide).toHaveBeenLastCalledWith('r1', 'x');
      expect(idb.deleteRide).toHaveBeenLastCalledWith('r1');
      expect(bridge.sent.filter((c) => c.type.startsWith('rides/'))).toEqual(
        [],
      );
    }
  });

  it('go to the host when it claims them, with IndexedDB as the mirror', async () => {
    const bridge = fakeTransport();
    const { rides } = createNativePlatform(
      { ...ALL, capabilities: { ...ALL.capabilities, rides: true } },
      bridge.transport,
    );
    idb.saveRide.mockClear();
    const saved = rides.save(RIDE);
    // Saves take turns with the background copy, so this goes out a tick later.
    await vi.waitFor(() => expect(bridge.sent).toHaveLength(1));
    expect(bridge.sent).toEqual([
      { type: 'rides/save', requestId: 1, ride: RIDE },
    ]);
    bridge.emit({ type: 'rides/result', requestId: 1, ok: true });
    await saved;
    expect(idb.saveRide).toHaveBeenCalledWith(RIDE);
  });
});

describe('native file import', () => {
  const WITH_IMPORT = {
    ...ALL,
    capabilities: { ...ALL.capabilities, fileImport: true },
  };

  it('takes the waiting file once something listens, and decodes it', () => {
    const bridge = fakeTransport();
    const platform = createNativePlatform(WITH_IMPORT, bridge.transport);
    expect(bridge.sent).toEqual([]);

    const files: unknown[] = [];
    platform.fileImport.onFile((file) => files.push(file));
    expect(bridge.sent).toEqual([{ type: 'import/take', requestId: 1 }]);

    bridge.emit({
      type: 'import/file',
      requestId: 1,
      file: { name: 'loop.gpx', data: btoa('<gpx/>') },
    });
    expect(files).toHaveLength(1);
    const [received] = files as {
      status: string;
      name: string;
      bytes: Uint8Array;
    }[];
    expect(received.status).toBe('ok');
    expect(received.name).toBe('loop.gpx');
    expect(new TextDecoder().decode(received.bytes)).toBe('<gpx/>');
  });

  it('asks again on import/ready and passes failures on', () => {
    const bridge = fakeTransport();
    const platform = createNativePlatform(WITH_IMPORT, bridge.transport);
    const files: unknown[] = [];
    platform.fileImport.onFile((file) => files.push(file));
    bridge.emit({ type: 'import/file', requestId: 1, file: null });

    bridge.emit({ type: 'import/ready' });
    expect(bridge.sent.at(-1)).toEqual({ type: 'import/take', requestId: 2 });
    bridge.emit({
      type: 'import/failed',
      requestId: 2,
      name: 'huge.gpx',
      reason: 'too-large',
    });
    expect(files).toEqual([{ status: 'too-large', name: 'huge.gpx' }]);
  });

  it('ignores answers to takes it did not send, or already had', () => {
    const bridge = fakeTransport();
    const platform = createNativePlatform(WITH_IMPORT, bridge.transport);
    const files: unknown[] = [];
    platform.fileImport.onFile((file) => files.push(file));
    const file = { name: 'a.gpx', data: btoa('x') };
    bridge.emit({ type: 'import/file', requestId: 7, file });
    bridge.emit({ type: 'import/file', requestId: 1, file });
    bridge.emit({ type: 'import/file', requestId: 1, file });
    expect(files).toHaveLength(1);
  });

  it('stops listening when the last handler goes', () => {
    const bridge = fakeTransport();
    const platform = createNativePlatform(WITH_IMPORT, bridge.transport);
    const handler = vi.fn();
    const stop = platform.fileImport.onFile(handler);
    stop();
    bridge.emit({ type: 'import/ready' });
    expect(bridge.sent).toEqual([{ type: 'import/take', requestId: 1 }]);
  });

  it('receives nothing from a host without the capability', () => {
    const bridge = fakeTransport();
    const platform = createNativePlatform(ALL, bridge.transport);
    platform.fileImport.onFile(() => {});
    expect(bridge.sent).toEqual([]);
  });
});
