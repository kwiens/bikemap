import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  decodePageEvent,
  isCompatibleHost,
} from '@bikemap/platform/native/protocol';
import type { PositionError, PositionFix } from '@bikemap/platform/types';
import {
  HOST_INFO,
  MAX_OPEN_WATCHES,
  MAX_PENDING_IMPORTS,
  MAX_SHARED_FILE_CHARS,
  WATCH_RESTART_DELAY_MS,
  createBridgeHost,
  decodeCommand,
  type BridgeHost,
} from './host';
import { createRideJournal } from '../recording/journal';
import { memoryJournalStorage } from '../recording/memory-storage';
import { memoryRideFiles } from '../rides/memory-files';
import { createHostRideStore, type HostRideStore } from '../rides/store';

function fix(timestamp: number, lng = -85.31): PositionFix {
  return {
    lng,
    lat: 35.05,
    accuracy: 5,
    altitude: 200,
    altitudeAccuracy: 5,
    speed: 3,
    heading: 90,
    timestamp,
  };
}

function command(body: Record<string, unknown>): string {
  return JSON.stringify({ source: 'bikemap', v: 1, ...body });
}

/** A promise the test settles by hand, for "while the prompt is up" cases. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

interface Harness {
  host: BridgeHost;
  /** Every event the page received, decoded. */
  delivered: Record<string, unknown>[];
  /** Raw JSON as delivered, to run through the page's own decoder. */
  deliveredJson: string[];
  emitFix: (fix: PositionFix) => void;
  /** The running location stream ends on its own. */
  emitStreamError: (error: PositionError) => void;
  emitHeading: (headingDegrees: number) => void;
  location: {
    watch: ReturnType<typeof vi.fn>;
    stopWatch: ReturnType<typeof vi.fn>;
    getCurrent: ReturnType<typeof vi.fn>;
  };
  keepAwake: {
    activate: ReturnType<typeof vi.fn>;
    deactivate: ReturnType<typeof vi.fn>;
  };
  heading: {
    requestPermission: ReturnType<typeof vi.fn>;
    watch: ReturnType<typeof vi.fn>;
    stopWatch: ReturnType<typeof vi.fn>;
  };
  share: {
    shareFile: ReturnType<typeof vi.fn>;
    shareLink: ReturnType<typeof vi.fn>;
  };
  haptics: { play: ReturnType<typeof vi.fn> };
  onPageReady: ReturnType<typeof vi.fn>;
  log: ReturnType<typeof vi.fn>;
}

function harness(): Harness {
  const delivered: Record<string, unknown>[] = [];
  const deliveredJson: string[] = [];
  let onFix: (fix: PositionFix) => void = () => {};
  let onStreamError: (error: PositionError) => void = () => {};
  let onHeading: (headingDegrees: number) => void = () => {};
  const stopWatch = vi.fn();
  const location = {
    watch: vi.fn(
      async (
        _options,
        fixListener: (fix: PositionFix) => void,
        errorListener: (error: PositionError) => void,
      ) => {
        onFix = fixListener;
        onStreamError = errorListener;
        return stopWatch;
      },
    ),
    stopWatch,
    getCurrent: vi.fn(async () => fix(7)),
  };
  const keepAwake = { activate: vi.fn(async () => {}), deactivate: vi.fn() };
  const stopHeading = vi.fn();
  const heading = {
    requestPermission: vi.fn(async () => true),
    watch: vi.fn(async (listener: (headingDegrees: number) => void) => {
      onHeading = listener;
      return stopHeading;
    }),
    stopWatch: stopHeading,
  };
  const share = {
    shareFile: vi.fn(async () => {}),
    shareLink: vi.fn(async () => {}),
  };
  const haptics = { play: vi.fn(async () => {}) };
  const onPageReady = vi.fn();
  const log = vi.fn();
  const journal = createRideJournal(memoryJournalStorage());
  const backgroundLocation = {
    requestPermission: vi.fn(async () => true),
    start: vi.fn(async () => {}),
    stop: vi.fn(async () => {}),
    isStarted: vi.fn(async () => false),
  };
  const host = createBridgeHost({
    location,
    keepAwake,
    heading,
    share,
    haptics,
    onPageReady,
    recording: { journal, location: backgroundLocation },
    rides: createHostRideStore(memoryRideFiles()),
    deliver: (json) => {
      deliveredJson.push(json);
      delivered.push(JSON.parse(json));
    },
    log,
  });
  return {
    host,
    delivered,
    deliveredJson,
    emitFix: (f) => onFix(f),
    emitStreamError: (error) => onStreamError(error),
    emitHeading: (degrees) => onHeading(degrees),
    location,
    keepAwake,
    heading,
    share,
    haptics,
    onPageReady,
    log,
  };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('host info', () => {
  it('claims every capability the app provides', () => {
    expect(HOST_INFO).toEqual({
      protocolVersion: 1,
      capabilities: {
        geolocation: true,
        keepAwake: true,
        heading: true,
        share: true,
        backgroundRecording: true,
        rides: true,
        haptics: true,
        fileImport: true,
      },
    });
  });

  it('is a host the page accepts', () => {
    // Through JSON, as `injectedJavaScriptObject` delivers it.
    expect(isCompatibleHost(JSON.parse(JSON.stringify(HOST_INFO)))).toBe(true);
  });
});

describe('decodeCommand', () => {
  it('accepts only our messages', () => {
    expect(decodeCommand(command({ type: 'keepAwake/acquire' }))).toEqual({
      type: 'keepAwake/acquire',
    });
    expect(decodeCommand('nope')).toBeNull();
    expect(decodeCommand('[]')).toBeNull();
    expect(
      decodeCommand(JSON.stringify({ type: 'keepAwake/acquire' })),
    ).toBeNull();
    // A host → page event is not a command.
    expect(decodeCommand(command({ type: 'geolocation/fix' }))).toBeNull();
    expect(
      decodeCommand(
        JSON.stringify({ source: 'bikemap', v: 2, type: 'keepAwake/acquire' }),
      ),
    ).toBeNull();
  });

  it('drops commands whose payload is malformed', () => {
    for (const body of [
      { type: 'geolocation/watch', watchId: '1', options: {} },
      { type: 'geolocation/watch', watchId: 1.5, options: {} },
      { type: 'geolocation/watch', watchId: 1, options: 'fast' },
      { type: 'geolocation/watch', watchId: 1, options: { timeoutMs: -1 } },
      {
        type: 'geolocation/watch',
        watchId: 1,
        options: { highAccuracy: 'yes' },
      },
      { type: 'geolocation/clearWatch' },
      { type: 'geolocation/getCurrent', options: {} },
      { type: 'heading/requestPermission', requestId: null },
      { type: 'share/link', requestId: 1, url: 42 },
      { type: 'share/file', requestId: 1, filename: 'a.gpx', mimeType: 'x' },
      { type: 'haptics/play' },
      { type: 'haptics/play', effect: 'buzz' },
      { type: 'haptics/play', effect: 7 },
    ]) {
      expect(decodeCommand(command(body)), JSON.stringify(body)).toBeNull();
    }
  });

  it('treats absent options as none', () => {
    expect(
      decodeCommand(command({ type: 'geolocation/watch', watchId: 3 })),
    ).toEqual({ type: 'geolocation/watch', watchId: 3, options: {} });
  });

  it('refuses a shared file larger than the bound', () => {
    const body = {
      type: 'share/file',
      requestId: 1,
      filename: 'ride.gpx',
      mimeType: 'application/gpx+xml',
    };
    expect(decodeCommand(command({ ...body, content: 'x' }))).not.toBeNull();
    expect(
      decodeCommand({
        source: 'bikemap',
        v: 1,
        ...body,
        content: 'x'.repeat(MAX_SHARED_FILE_CHARS + 1),
      }),
    ).toBeNull();
  });
});

describe('page ready', () => {
  it('tells the app, once per message, and answers nothing', () => {
    const h = harness();
    h.host.handleMessage(command({ type: 'page/ready' }));
    expect(h.onPageReady).toHaveBeenCalledTimes(1);
    // A reload, or the next page, announces itself again.
    h.host.pageReloaded();
    h.host.handleMessage(command({ type: 'page/ready' }));
    expect(h.onPageReady).toHaveBeenCalledTimes(2);
    expect(h.delivered).toEqual([]);
  });

  it('is decoded under the current protocol version', () => {
    expect(decodeCommand(command({ type: 'page/ready' }))).toEqual({
      type: 'page/ready',
    });
    expect(
      decodeCommand(JSON.stringify({ source: 'bikemap', type: 'page/ready' })),
    ).toBeNull();
  });

  it('is ignored after dispose', () => {
    const h = harness();
    h.host.dispose();
    h.host.handleMessage(command({ type: 'page/ready' }));
    expect(h.onPageReady).not.toHaveBeenCalled();
  });
});

describe('haptics', () => {
  it('plays each effect the page names, with no reply', async () => {
    const h = harness();
    for (const effect of ['selection', 'success', 'warning']) {
      h.host.handleMessage(command({ type: 'haptics/play', effect }));
    }
    await tick();
    expect(h.haptics.play.mock.calls).toEqual([
      ['selection'],
      ['success'],
      ['warning'],
    ]);
    expect(h.delivered).toEqual([]);
  });

  it('ignores an effect it does not know', () => {
    const h = harness();
    h.host.handleMessage(command({ type: 'haptics/play', effect: 'error' }));
    expect(h.haptics.play).not.toHaveBeenCalled();
  });

  it('logs a haptic the device could not play, and carries on', async () => {
    const h = harness();
    h.haptics.play.mockRejectedValueOnce(new Error('no taptic engine'));
    h.host.handleMessage(command({ type: 'haptics/play', effect: 'success' }));
    await tick();
    expect(h.log).toHaveBeenCalledWith('Haptic failed', expect.any(Error));
    h.host.handleMessage(command({ type: 'keepAwake/acquire' }));
    expect(h.keepAwake.activate).toHaveBeenCalled();
  });
});

describe('geolocation', () => {
  let h: Harness;
  beforeEach(() => {
    h = harness();
  });

  it('streams fixes to the watch that asked and stops on clear', async () => {
    h.host.handleMessage(
      command({
        type: 'geolocation/watch',
        watchId: 1,
        options: { highAccuracy: true },
      }),
    );
    await tick();
    expect(h.location.watch).toHaveBeenCalledWith(
      { highAccuracy: true },
      expect.any(Function),
      expect.any(Function),
    );

    h.emitFix(fix(100));
    expect(h.delivered).toEqual([
      {
        source: 'bikemap',
        v: 1,
        type: 'geolocation/fix',
        watchId: 1,
        fix: fix(100),
      },
    ]);

    h.host.handleMessage(
      command({ type: 'geolocation/clearWatch', watchId: 1 }),
    );
    expect(h.location.stopWatch).toHaveBeenCalledTimes(1);
    h.emitFix(fix(200));
    expect(h.delivered).toHaveLength(1);
  });

  it('sends events the page’s own decoder accepts', async () => {
    h.host.handleMessage(
      command({ type: 'geolocation/watch', watchId: 1, options: {} }),
    );
    await tick();
    h.emitFix(fix(100));
    expect(decodePageEvent(h.deliveredJson[0])).toEqual({
      type: 'geolocation/fix',
      watchId: 1,
      fix: fix(100),
    });
  });

  it('stops a watch that was cleared while the permission prompt was up', async () => {
    const starting = deferred<() => void>();
    h.location.watch.mockImplementationOnce(() => starting.promise);
    h.host.handleMessage(
      command({ type: 'geolocation/watch', watchId: 1, options: {} }),
    );
    h.host.handleMessage(
      command({ type: 'geolocation/clearWatch', watchId: 1 }),
    );
    const stop = vi.fn();
    starting.resolve(stop);
    await tick();
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('reports a refused permission as an error on the watch', async () => {
    h.location.watch.mockRejectedValueOnce({
      code: 'permission-denied',
      message: 'Location permission denied',
    });
    h.host.handleMessage(
      command({ type: 'geolocation/watch', watchId: 4, options: {} }),
    );
    await tick();
    expect(h.delivered).toEqual([
      {
        source: 'bikemap',
        v: 1,
        type: 'geolocation/error',
        watchId: 4,
        error: {
          code: 'permission-denied',
          message: 'Location permission denied',
        },
      },
    ]);
  });

  it('reports anything else that goes wrong as unavailable', async () => {
    h.location.watch.mockRejectedValueOnce(new Error('GPS exploded'));
    h.host.handleMessage(
      command({ type: 'geolocation/watch', watchId: 4, options: {} }),
    );
    await tick();
    expect(h.delivered[0].error).toEqual({
      code: 'unavailable',
      message: 'GPS exploded',
    });
  });

  it('replaces a watch re-opened under the same id', async () => {
    h.host.handleMessage(
      command({ type: 'geolocation/watch', watchId: 1, options: {} }),
    );
    await tick();
    h.host.handleMessage(
      command({ type: 'geolocation/watch', watchId: 1, options: {} }),
    );
    await tick();
    expect(h.location.watch).toHaveBeenCalledTimes(2);
    expect(h.location.stopWatch).toHaveBeenCalledTimes(1);
  });

  it('refuses watches past the bound instead of opening GPS without limit', async () => {
    for (let watchId = 1; watchId <= MAX_OPEN_WATCHES + 1; watchId += 1) {
      h.host.handleMessage(
        command({ type: 'geolocation/watch', watchId, options: {} }),
      );
    }
    await tick();
    expect(h.location.watch).toHaveBeenCalledTimes(MAX_OPEN_WATCHES);
    expect(h.delivered).toEqual([
      expect.objectContaining({
        type: 'geolocation/error',
        watchId: MAX_OPEN_WATCHES + 1,
        error: expect.objectContaining({ code: 'unavailable' }),
      }),
    ]);
  });

  it('answers a single-fix request, and its failure', async () => {
    h.host.handleMessage(
      command({
        type: 'geolocation/getCurrent',
        requestId: 9,
        options: { highAccuracy: false, maximumAgeMs: 60_000 },
      }),
    );
    await tick();
    expect(h.location.getCurrent).toHaveBeenCalledWith({
      highAccuracy: false,
      maximumAgeMs: 60_000,
    });
    expect(h.delivered[0]).toMatchObject({
      type: 'geolocation/current',
      requestId: 9,
      fix: fix(7),
    });

    h.location.getCurrent.mockRejectedValueOnce({
      code: 'timeout',
      message: 'Timed out waiting for a fix',
    });
    h.host.handleMessage(
      command({ type: 'geolocation/getCurrent', requestId: 10, options: {} }),
    );
    await tick();
    expect(h.delivered[1]).toMatchObject({
      type: 'geolocation/currentError',
      requestId: 10,
      error: { code: 'timeout' },
    });
  });
});

describe('a location stream that ends on its own', () => {
  const LOST: PositionError = {
    code: 'unavailable',
    message: 'kCLErrorDomain',
  };
  let h: Harness;

  beforeEach(() => {
    vi.useFakeTimers();
    h = harness();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const settle = () => vi.advanceTimersByTimeAsync(0);

  async function openWatch() {
    h.host.handleMessage(
      command({ type: 'geolocation/watch', watchId: 1, options: {} }),
    );
    await settle();
  }

  it('is over if it never produced a fix, as the page will treat it', async () => {
    await openWatch();
    h.emitStreamError(LOST);
    expect(h.delivered).toEqual([
      expect.objectContaining({ type: 'geolocation/error', error: LOST }),
    ]);
    await vi.advanceTimersByTimeAsync(WATCH_RESTART_DELAY_MS * 2);
    expect(h.location.watch).toHaveBeenCalledTimes(1);
  });

  it('is restarted after a fix, because the page keeps recording and waits', async () => {
    await openWatch();
    h.emitFix(fix(100));
    h.emitStreamError(LOST);
    expect(h.delivered[1]).toMatchObject({
      type: 'geolocation/error',
      watchId: 1,
      error: LOST,
    });
    expect(h.location.stopWatch).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(WATCH_RESTART_DELAY_MS - 1);
    expect(h.location.watch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.location.watch).toHaveBeenCalledTimes(2);

    h.emitFix(fix(200));
    expect(h.delivered[2]).toMatchObject({
      type: 'geolocation/fix',
      watchId: 1,
      fix: fix(200),
    });
  });

  it('keeps trying, one attempt per interval, while the restart fails', async () => {
    await openWatch();
    h.emitFix(fix(100));
    h.location.watch.mockRejectedValue(LOST);
    h.emitStreamError(LOST);
    await vi.advanceTimersByTimeAsync(WATCH_RESTART_DELAY_MS * 3);
    // The first start, then one attempt for each interval that elapsed.
    expect(h.location.watch).toHaveBeenCalledTimes(4);
  });

  it('ends for good when permission was taken away', async () => {
    await openWatch();
    h.emitFix(fix(100));
    h.emitStreamError({ code: 'permission-denied', message: 'revoked' });
    expect(h.delivered[1]).toMatchObject({
      type: 'geolocation/error',
      error: { code: 'permission-denied' },
    });
    await vi.advanceTimersByTimeAsync(WATCH_RESTART_DELAY_MS * 2);
    expect(h.location.watch).toHaveBeenCalledTimes(1);
  });

  it('is not restarted once the page has cleared the watch or gone away', async () => {
    await openWatch();
    h.emitFix(fix(100));
    h.emitStreamError(LOST);
    h.host.handleMessage(
      command({ type: 'geolocation/clearWatch', watchId: 1 }),
    );
    await vi.advanceTimersByTimeAsync(WATCH_RESTART_DELAY_MS * 2);
    expect(h.location.watch).toHaveBeenCalledTimes(1);

    await openWatch();
    h.emitFix(fix(300));
    h.emitStreamError(LOST);
    h.host.pageReloaded();
    await vi.advanceTimersByTimeAsync(WATCH_RESTART_DELAY_MS * 2);
    expect(h.location.watch).toHaveBeenCalledTimes(2);
  });

  it('reports each ended stream once, even if it errors again', async () => {
    await openWatch();
    h.emitFix(fix(100));
    h.emitStreamError(LOST);
    h.emitStreamError(LOST);
    expect(
      h.delivered.filter((event) => event.type === 'geolocation/error'),
    ).toHaveLength(1);
  });
});

describe('keep awake', () => {
  it('holds once however often it is asked, and releases once', () => {
    const h = harness();
    h.host.handleMessage(command({ type: 'keepAwake/acquire' }));
    h.host.handleMessage(command({ type: 'keepAwake/acquire' }));
    expect(h.keepAwake.activate).toHaveBeenCalledTimes(1);
    h.host.handleMessage(command({ type: 'keepAwake/release' }));
    h.host.handleMessage(command({ type: 'keepAwake/release' }));
    expect(h.keepAwake.deactivate).toHaveBeenCalledTimes(1);
  });

  it('logs a failure instead of throwing', async () => {
    const h = harness();
    h.keepAwake.activate.mockRejectedValueOnce(new Error('no activity'));
    h.host.handleMessage(command({ type: 'keepAwake/acquire' }));
    await tick();
    expect(h.log).toHaveBeenCalledWith('Keep awake failed', expect.any(Error));
  });
});

describe('heading', () => {
  let h: Harness;
  beforeEach(() => {
    h = harness();
  });

  it('answers the permission request, and treats a failure as a refusal', async () => {
    h.host.handleMessage(
      command({ type: 'heading/requestPermission', requestId: 2 }),
    );
    await tick();
    expect(h.delivered[0]).toMatchObject({
      type: 'heading/permission',
      requestId: 2,
      granted: true,
    });

    h.heading.requestPermission.mockRejectedValueOnce(new Error('nope'));
    h.host.handleMessage(
      command({ type: 'heading/requestPermission', requestId: 3 }),
    );
    await tick();
    expect(h.delivered[1]).toMatchObject({ requestId: 3, granted: false });
  });

  it('opens one sensor stream however often it is asked', async () => {
    h.host.handleMessage(command({ type: 'heading/watch' }));
    h.host.handleMessage(command({ type: 'heading/watch' }));
    await tick();
    expect(h.heading.watch).toHaveBeenCalledTimes(1);

    h.emitHeading(45);
    expect(h.delivered).toEqual([
      { source: 'bikemap', v: 1, type: 'heading/reading', headingDegrees: 45 },
    ]);

    h.host.handleMessage(command({ type: 'heading/clearWatch' }));
    expect(h.heading.stopWatch).toHaveBeenCalledTimes(1);
    h.emitHeading(90);
    expect(h.delivered).toHaveLength(1);
  });

  it('stops a sensor that was cleared while it was starting', async () => {
    const starting = deferred<() => void>();
    h.heading.watch.mockImplementationOnce(() => starting.promise);
    h.host.handleMessage(command({ type: 'heading/watch' }));
    h.host.handleMessage(command({ type: 'heading/clearWatch' }));
    const stop = vi.fn();
    starting.resolve(stop);
    await tick();
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('can be watched again after the sensor failed to start', async () => {
    h.heading.watch.mockRejectedValueOnce(new Error('no compass'));
    h.host.handleMessage(command({ type: 'heading/watch' }));
    await tick();
    h.host.handleMessage(command({ type: 'heading/watch' }));
    await tick();
    expect(h.heading.watch).toHaveBeenCalledTimes(2);
  });
});

describe('share', () => {
  let h: Harness;
  beforeEach(() => {
    h = harness();
  });

  it('hands a file to the share sheet and reports back when it closes', async () => {
    h.host.handleMessage(
      command({
        type: 'share/file',
        requestId: 5,
        filename: 'ride.gpx',
        mimeType: 'application/gpx+xml',
        content: '<gpx/>',
      }),
    );
    await tick();
    expect(h.share.shareFile).toHaveBeenCalledWith({
      filename: 'ride.gpx',
      mimeType: 'application/gpx+xml',
      content: '<gpx/>',
    });
    expect(h.delivered).toEqual([
      { source: 'bikemap', v: 1, type: 'share/result', requestId: 5, ok: true },
    ]);
  });

  it('shares a link', async () => {
    h.host.handleMessage(
      command({
        type: 'share/link',
        requestId: 6,
        url: 'https://bikechatt.com/?trail=x',
      }),
    );
    await tick();
    expect(h.share.shareLink).toHaveBeenCalledWith(
      'https://bikechatt.com/?trail=x',
    );
    expect(h.delivered[0]).toMatchObject({ requestId: 6, ok: true });
  });

  it('always answers, because the page does not time a share out', async () => {
    h.share.shareFile.mockRejectedValueOnce(new Error('disk full'));
    h.host.handleMessage(
      command({
        type: 'share/file',
        requestId: 7,
        filename: 'ride.gpx',
        mimeType: 'application/gpx+xml',
        content: '<gpx/>',
      }),
    );
    await tick();
    expect(h.delivered).toEqual([
      {
        source: 'bikemap',
        v: 1,
        type: 'share/result',
        requestId: 7,
        ok: false,
      },
    ]);
  });
});

describe('page lifecycle', () => {
  let h: Harness;
  beforeEach(() => {
    h = harness();
  });

  async function holdEverything() {
    h.host.handleMessage(
      command({ type: 'geolocation/watch', watchId: 1, options: {} }),
    );
    h.host.handleMessage(command({ type: 'keepAwake/acquire' }));
    h.host.handleMessage(command({ type: 'heading/watch' }));
    await tick();
  }

  it('releases what a page was holding when a new document loads', async () => {
    await holdEverything();
    h.host.pageReloaded();
    expect(h.location.stopWatch).toHaveBeenCalledTimes(1);
    expect(h.heading.stopWatch).toHaveBeenCalledTimes(1);
    expect(h.keepAwake.deactivate).toHaveBeenCalledTimes(1);

    // The old page's streams are silent; the new page starts clean.
    h.emitFix(fix(100));
    h.emitHeading(10);
    expect(h.delivered).toEqual([]);
    h.host.handleMessage(command({ type: 'keepAwake/acquire' }));
    expect(h.keepAwake.activate).toHaveBeenCalledTimes(2);
  });

  it('never answers the new page with the old page’s result', async () => {
    // Request ids start again from 1 on every page, so a late answer would
    // be taken for the new page's own request.
    const slowFix = deferred<PositionFix>();
    h.location.getCurrent.mockImplementationOnce(() => slowFix.promise);
    const openSheet = deferred<void>();
    h.share.shareLink.mockImplementationOnce(() => openSheet.promise);
    h.host.handleMessage(
      command({ type: 'geolocation/getCurrent', requestId: 1, options: {} }),
    );
    h.host.handleMessage(
      command({ type: 'share/link', requestId: 1, url: 'https://x.test/' }),
    );

    h.host.pageReloaded();
    slowFix.resolve(fix(1));
    openSheet.resolve();
    await tick();
    expect(h.delivered).toEqual([]);
  });

  it('goes quiet once disposed', async () => {
    await holdEverything();
    h.host.dispose();
    expect(h.location.stopWatch).toHaveBeenCalledTimes(1);
    expect(h.keepAwake.deactivate).toHaveBeenCalledTimes(1);

    h.host.handleMessage(command({ type: 'keepAwake/acquire' }));
    h.host.pageReloaded();
    h.host.dispose();
    expect(h.keepAwake.activate).toHaveBeenCalledTimes(1);
    expect(h.keepAwake.deactivate).toHaveBeenCalledTimes(1);
  });
});

describe('ride recording through the host', () => {
  function recordingHost() {
    const journal = createRideJournal(memoryJournalStorage());
    let isStarted = false;
    const backgroundLocation = {
      requestPermission: vi.fn(async () => true),
      start: vi.fn(async () => {
        isStarted = true;
      }),
      stop: vi.fn(async () => {
        isStarted = false;
      }),
      isStarted: vi.fn(async () => isStarted),
    };
    const delivered: Record<string, unknown>[] = [];
    const host = createBridgeHost({
      location: { watch: vi.fn(), getCurrent: vi.fn() },
      keepAwake: { activate: vi.fn(async () => {}), deactivate: vi.fn() },
      heading: { requestPermission: vi.fn(), watch: vi.fn() },
      share: { shareFile: vi.fn(), shareLink: vi.fn() },
      haptics: { play: vi.fn(async () => {}) },
      recording: { journal, location: backgroundLocation },
      rides: createHostRideStore(memoryRideFiles()),
      deliver: (json) => delivered.push(JSON.parse(json)),
    });
    return { host, journal, backgroundLocation, delivered };
  }

  async function startRide(h: ReturnType<typeof recordingHost>) {
    h.host.handleMessage(
      command({
        type: 'recording/start',
        requestId: 1,
        recordingId: 'ride',
        startedAt: 1000,
      }),
    );
    // recover() is queued ahead of the start; let both settle.
    for (let i = 0; i < 5; i++) await tick();
  }

  it('decodes the recording commands and drops malformed ones', () => {
    expect(
      decodeCommand(
        command({
          type: 'recording/start',
          requestId: 1,
          recordingId: 'r',
          startedAt: 5,
        }),
      ),
    ).toEqual({
      type: 'recording/start',
      requestId: 1,
      recordingId: 'r',
      startedAt: 5,
    });
    expect(
      decodeCommand(
        command({ type: 'recording/ack', recordingId: 'r', throughSeq: 0 }),
      ),
    ).toEqual({ type: 'recording/ack', recordingId: 'r', throughSeq: 0 });
    for (const body of [
      { type: 'recording/start', requestId: 1, recordingId: '', startedAt: 5 },
      { type: 'recording/start', requestId: 1, recordingId: 'r' },
      {
        type: 'recording/start',
        requestId: 1,
        recordingId: 'x'.repeat(65),
        startedAt: 5,
      },
      { type: 'recording/pause', recordingId: 'r', at: -1 },
      { type: 'recording/resume', recordingId: 7, at: 1 },
      { type: 'recording/stop' },
      { type: 'recording/ack', recordingId: 'r', throughSeq: 1.5 },
      { type: 'recording/ack', recordingId: 'r', throughSeq: -1 },
      { type: 'recording/sync' },
      { type: 'recording/replay', requestId: 1, recordingId: 'r' },
    ]) {
      expect(decodeCommand(command(body))).toBeNull();
    }
  });

  it('starts a background recording and streams fixes the page can decode', async () => {
    const h = recordingHost();
    await startRide(h);
    expect(h.backgroundLocation.start).toHaveBeenCalledTimes(1);
    h.journal.append([fix(2000), fix(3000)]);
    const events = h.delivered.map((event) =>
      decodePageEvent(JSON.stringify(event)),
    );
    expect(events.map((event) => event?.type)).toEqual([
      'recording/state',
      'recording/fixes',
    ]);
  });

  it('keeps recording across a reload and disposal; only recording/stop ends it', async () => {
    const h = recordingHost();
    await startRide(h);
    h.host.pageReloaded();
    h.host.dispose();
    await tick();
    expect(h.backgroundLocation.stop).not.toHaveBeenCalled();
    expect(h.journal.snapshot()?.recordingId).toBe('ride');
  });

  it('streams only while the app is active', async () => {
    const h = recordingHost();
    await startRide(h);
    h.host.appStateChanged(false);
    h.journal.append([fix(2000)]);
    expect(h.delivered.map((e) => e.type)).toEqual(['recording/state']);
    h.host.appStateChanged(true);
    expect(h.delivered.map((e) => e.type)).toEqual([
      'recording/state',
      'recording/fixes',
    ]);
  });
});

describe('saved rides', () => {
  const RIDE = {
    id: 'ride-1',
    name: 'Riverwalk',
    startTime: 1000,
    endTime: 2000,
    points: [
      { lng: -85.3, lat: 35.0, altitude: 200, timestamp: 1000 },
      { lng: -85.31, lat: 35.01, altitude: null, timestamp: 2000 },
    ],
    stats: {
      distance: 1500,
      elapsedTime: 1000,
      movingTime: 900,
      avgSpeed: 1.6,
      maxSpeed: 4,
      elevationGain: 10,
      elevationLoss: 2,
      elevationMin: 190,
      elevationMax: 210,
    },
    bounds: [-85.31, 35, -85.3, 35.01],
  };

  function ridesHost(
    rides: HostRideStore = createHostRideStore(memoryRideFiles()),
  ) {
    const delivered: Record<string, unknown>[] = [];
    const deliveredJson: string[] = [];
    const log = vi.fn();
    const host = createBridgeHost({
      location: { watch: vi.fn(), getCurrent: vi.fn() },
      keepAwake: { activate: vi.fn(async () => {}), deactivate: vi.fn() },
      heading: { requestPermission: vi.fn(), watch: vi.fn() },
      share: { shareFile: vi.fn(), shareLink: vi.fn() },
      haptics: { play: vi.fn(async () => {}) },
      recording: {
        journal: createRideJournal(memoryJournalStorage()),
        location: {
          requestPermission: vi.fn(async () => true),
          start: vi.fn(async () => {}),
          stop: vi.fn(async () => {}),
          isStarted: vi.fn(async () => false),
        },
      },
      rides,
      deliver: (json) => {
        deliveredJson.push(json);
        delivered.push(JSON.parse(json));
      },
      log,
    });
    return { host, delivered, deliveredJson, log };
  }

  it('saves, lists, loads, renames and deletes, in answers the page decodes', async () => {
    const h = ridesHost();
    h.host.handleMessage(
      command({ type: 'rides/save', requestId: 1, ride: RIDE }),
    );
    await tick();
    h.host.handleMessage(
      command({
        type: 'rides/rename',
        requestId: 2,
        rideId: 'ride-1',
        name: 'Loop',
      }),
    );
    await tick();
    h.host.handleMessage(command({ type: 'rides/list', requestId: 3 }));
    await tick();
    h.host.handleMessage(
      command({ type: 'rides/load', requestId: 4, rideId: 'ride-1' }),
    );
    await tick();
    h.host.handleMessage(
      command({ type: 'rides/delete', requestId: 5, rideId: 'ride-1' }),
    );
    await tick();
    h.host.handleMessage(
      command({ type: 'rides/load', requestId: 6, rideId: 'ride-1' }),
    );
    await tick();

    const events = h.deliveredJson.map(decodePageEvent);
    expect(events).toEqual([
      { type: 'rides/result', requestId: 1, ok: true },
      { type: 'rides/result', requestId: 2, ok: true },
      {
        type: 'rides/listed',
        requestId: 3,
        rides: [
          {
            id: 'ride-1',
            name: 'Loop',
            startTime: 1000,
            stats: RIDE.stats,
          },
        ],
        deletedIds: [],
      },
      { type: 'rides/loaded', requestId: 4, ride: { ...RIDE, name: 'Loop' } },
      { type: 'rides/result', requestId: 5, ok: true },
      { type: 'rides/loaded', requestId: 6, ride: null },
    ]);
  });

  it('answers a malformed ride as invalid instead of dropping the request', async () => {
    const h = ridesHost();
    h.host.handleMessage(
      command({
        type: 'rides/save',
        requestId: 1,
        ride: { ...RIDE, points: [{ lng: 'x' }] },
      }),
    );
    h.host.handleMessage(
      command({
        type: 'rides/rename',
        requestId: 2,
        rideId: 'ride-1',
        name: '',
      }),
    );
    h.host.handleMessage(
      command({ type: 'rides/delete', requestId: 3, rideId: 'x'.repeat(65) }),
    );
    // No requestId: nothing to answer.
    h.host.handleMessage(command({ type: 'rides/save', ride: RIDE }));
    await tick();
    expect(h.delivered.map((e) => [e.requestId, e.ok, e.error])).toEqual([
      [1, false, 'invalid'],
      [2, false, 'invalid'],
      [3, false, 'invalid'],
    ]);
  });

  it('answers a store that throws as a storage failure', async () => {
    const failing: HostRideStore = {
      list: vi.fn(async () => {
        throw new Error('EIO');
      }),
      load: vi.fn(async () => null),
      save: vi.fn(async () => ({ ok: true as const })),
      rename: vi.fn(async () => ({ ok: true as const })),
      delete: vi.fn(async () => ({ ok: true as const })),
    };
    const h = ridesHost(failing);
    h.host.handleMessage(command({ type: 'rides/list', requestId: 9 }));
    await tick();
    expect(h.delivered).toEqual([
      expect.objectContaining({
        type: 'rides/result',
        requestId: 9,
        ok: false,
        error: 'storage',
      }),
    ]);
  });

  it('finishes a save across a reload but answers only the page that asked', async () => {
    const save = deferred<{ ok: true }>();
    const store = createHostRideStore(memoryRideFiles());
    const slow: HostRideStore = { ...store, save: vi.fn(() => save.promise) };
    const h = ridesHost(slow);
    h.host.handleMessage(
      command({ type: 'rides/save', requestId: 1, ride: RIDE }),
    );
    h.host.pageReloaded();
    save.resolve({ ok: true });
    await tick();
    expect(slow.save).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'ride-1' }),
      false,
    );
    expect(h.delivered).toEqual([]);
  });

  it('passes ifAbsent through', async () => {
    const store = createHostRideStore(memoryRideFiles());
    const spy: HostRideStore = { ...store, save: vi.fn(store.save) };
    const h = ridesHost(spy);
    h.host.handleMessage(
      command({ type: 'rides/save', requestId: 1, ride: RIDE, ifAbsent: true }),
    );
    await tick();
    expect(spy.save).toHaveBeenCalledWith(expect.anything(), true);
  });
});

describe('imported files', () => {
  const gpx = {
    kind: 'file' as const,
    file: { name: 'loop.gpx', data: 'PGdweC8+' },
  };

  function take(h: Harness, requestId: number): void {
    h.host.handleMessage(command({ type: 'import/take', requestId }));
  }

  it('answers a take with nothing waiting', () => {
    const h = harness();
    take(h, 1);
    expect(h.delivered).toEqual([
      expect.objectContaining({
        type: 'import/file',
        requestId: 1,
        file: null,
      }),
    ]);
  });

  it('announces a file, then hands it to the first take only', () => {
    const h = harness();
    h.host.fileReceived(gpx);
    expect(h.delivered).toEqual([
      expect.objectContaining({ type: 'import/ready' }),
    ]);
    take(h, 1);
    take(h, 2);
    expect(h.delivered.slice(1)).toEqual([
      expect.objectContaining({
        type: 'import/file',
        requestId: 1,
        file: gpx.file,
      }),
      expect.objectContaining({
        type: 'import/file',
        requestId: 2,
        file: null,
      }),
    ]);
    // What the page's own decoder makes of them.
    expect(decodePageEvent(h.deliveredJson[1])).toEqual({
      type: 'import/file',
      requestId: 1,
      file: gpx.file,
    });
  });

  it('keeps a file across a page reload until a page takes it', () => {
    const h = harness();
    h.host.fileReceived(gpx);
    h.host.pageReloaded();
    take(h, 1);
    expect(h.delivered.at(-1)).toEqual(
      expect.objectContaining({ type: 'import/file', file: gpx.file }),
    );
  });

  it('passes on a failure, and says when more are waiting', () => {
    const h = harness();
    h.host.fileReceived({
      kind: 'failed',
      name: 'big.gpx',
      reason: 'too-large',
    });
    h.host.fileReceived(gpx);
    h.delivered.length = 0;
    take(h, 1);
    expect(h.delivered).toEqual([
      expect.objectContaining({
        type: 'import/failed',
        requestId: 1,
        name: 'big.gpx',
        reason: 'too-large',
      }),
      expect.objectContaining({ type: 'import/ready' }),
    ]);
  });

  it('holds a bounded number, dropping the oldest', () => {
    const h = harness();
    for (let i = 0; i <= MAX_PENDING_IMPORTS; i++) {
      h.host.fileReceived({
        kind: 'file',
        file: { name: `${i}.gpx`, data: 'AAAA' },
      });
    }
    h.delivered.length = 0;
    for (let i = 1; i <= MAX_PENDING_IMPORTS + 1; i++) take(h, i);
    const names = h.delivered
      .filter((event) => event.type === 'import/file')
      .map((event) => (event.file as { name: string } | null)?.name ?? null);
    expect(names).toEqual(['1.gpx', '2.gpx', '3.gpx', '4.gpx', null]);
  });

  it('ignores a take without a request id', () => {
    expect(decodeCommand(command({ type: 'import/take' }))).toBeNull();
    expect(
      decodeCommand(command({ type: 'import/take', requestId: '1' })),
    ).toBeNull();
    expect(
      decodeCommand(command({ type: 'import/take', requestId: 4 })),
    ).toEqual({
      type: 'import/take',
      requestId: 4,
    });
  });

  it('does nothing once disposed', () => {
    const h = harness();
    h.host.dispose();
    h.host.fileReceived(gpx);
    expect(h.delivered).toEqual([]);
  });
});
