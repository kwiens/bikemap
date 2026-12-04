import { createPositionWatch } from '../position-watch';
import type {
  FileImportService,
  GeolocationService,
  HapticsService,
  HeadingService,
  ImportedFile,
  KeepAwakeService,
  PlatformServices,
  PositionError,
  PositionFix,
  RecordedFixBatch,
  RecordingService,
  RecordingSnapshot,
  ShareOutcome,
  ShareService,
  Unsubscribe,
} from '../types';
import { createWebPlatform } from '../web';
import type { NativeHostInfo, PageEvent } from './protocol';
import { createNativeRides } from './rides';
import {
  type BridgeTransport,
  createReactNativeWebViewTransport,
} from './transport';

// Responses that never arrive (host crash, dropped message) must not hang a
// caller forever; a timeout surfaces as the same error the Web API would give.
const RESPONSE_TIMEOUT_MS = 10_000;
// A one-off fix is given the GPS timeout the caller asked for plus the bridge
// round trip, so a host that answers right at its own deadline still counts.
const BRIDGE_SLACK_MS = 2_000;

function createNativeGeolocation(
  transport: BridgeTransport,
): GeolocationService {
  let nextWatchId = 1;
  let nextRequestId = 1;

  return {
    isSupported: () => true,

    watchPosition(onFix, onError, options = {}) {
      const watchId = nextWatchId++;
      const stop = transport.onEvent((event) => {
        if (event.type === 'geolocation/fix' && event.watchId === watchId) {
          onFix(event.fix);
        } else if (
          event.type === 'geolocation/error' &&
          event.watchId === watchId
        ) {
          onError(event.error);
        }
      });
      try {
        transport.send({ type: 'geolocation/watch', watchId, options });
      } catch {
        stop();
        onError({
          code: 'unavailable',
          message: 'The native host could not start GPS.',
        });
        return () => {};
      }
      return () => {
        stop();
        try {
          transport.send({ type: 'geolocation/clearWatch', watchId });
        } catch {
          // The local watch is already detached when the host goes away.
        }
      };
    },

    getCurrentPosition(options = {}) {
      const requestId = nextRequestId++;
      return new Promise<PositionFix>((resolve, reject) => {
        let stop: Unsubscribe = () => {};
        const timer = setTimeout(
          () => {
            stop();
            const error: PositionError = {
              code: 'timeout',
              message: 'The native host did not answer in time',
            };
            reject(error);
          },
          options.timeoutMs !== undefined
            ? options.timeoutMs + BRIDGE_SLACK_MS
            : RESPONSE_TIMEOUT_MS,
        );
        stop = transport.onEvent((event) => {
          if (
            event.type === 'geolocation/current' &&
            event.requestId === requestId
          ) {
            clearTimeout(timer);
            stop();
            resolve(event.fix);
          } else if (
            event.type === 'geolocation/currentError' &&
            event.requestId === requestId
          ) {
            clearTimeout(timer);
            stop();
            reject(event.error);
          }
        });
        try {
          transport.send({
            type: 'geolocation/getCurrent',
            requestId,
            options,
          });
        } catch {
          clearTimeout(timer);
          stop();
          reject({
            code: 'unavailable',
            message: 'The native host could not request a GPS fix.',
          } satisfies PositionError);
        }
      });
    },
  };
}

function createNativeKeepAwake(transport: BridgeTransport): KeepAwakeService {
  let holders = 0;
  return {
    isSupported: () => true,
    acquire() {
      if (holders === 0) {
        try {
          transport.send({ type: 'keepAwake/acquire' });
        } catch {
          return () => {};
        }
      }
      holders += 1;
      let isReleased = false;
      return () => {
        if (isReleased) return;
        isReleased = true;
        holders -= 1;
        if (holders === 0) {
          try {
            transport.send({ type: 'keepAwake/release' });
          } catch {
            // The next holder can acquire a new lock.
          }
        }
      };
    },
  };
}

function createNativeHaptics(transport: BridgeTransport): HapticsService {
  return {
    play(effect) {
      try {
        transport.send({ type: 'haptics/play', effect });
      } catch {
        // A haptic is decoration: a closed channel loses it, nothing else.
      }
    },
  };
}

function createNativeHeading(transport: BridgeTransport): HeadingService {
  let nextRequestId = 1;
  let watchers = 0;
  return {
    isSupported: () => true,

    requestPermission() {
      const requestId = nextRequestId++;
      return new Promise<boolean>((resolve) => {
        let stop: Unsubscribe = () => {};
        const timer = setTimeout(() => {
          stop();
          resolve(false);
        }, RESPONSE_TIMEOUT_MS);
        stop = transport.onEvent((event) => {
          if (
            event.type === 'heading/permission' &&
            event.requestId === requestId
          ) {
            clearTimeout(timer);
            stop();
            resolve(event.granted);
          }
        });
        try {
          transport.send({ type: 'heading/requestPermission', requestId });
        } catch {
          clearTimeout(timer);
          stop();
          resolve(false);
        }
      });
    },

    watchHeading(onHeading) {
      const stop = transport.onEvent((event) => {
        if (event.type === 'heading/reading') onHeading(event.headingDegrees);
      });
      if (watchers === 0) {
        try {
          transport.send({ type: 'heading/watch' });
        } catch {
          stop();
          return () => {};
        }
      }
      watchers += 1;
      let isStopped = false;
      return () => {
        if (isStopped) return;
        isStopped = true;
        stop();
        watchers -= 1;
        if (watchers === 0) {
          try {
            transport.send({ type: 'heading/clearWatch' });
          } catch {
            // The local listener has already been removed.
          }
        }
      };
    },
  };
}

function createNativeShare(transport: BridgeTransport): ShareService {
  let nextRequestId = 1;

  // A share sheet stays open as long as the rider likes, so there is no
  // timeout: the promise settles when the host reports back.
  function awaitResult(
    requestId: number,
    send: () => void,
  ): Promise<ShareOutcome> {
    return new Promise((resolve) => {
      const stop = transport.onEvent((event) => {
        if (event.type === 'share/result' && event.requestId === requestId) {
          stop();
          resolve(event.ok ? 'shared' : 'failed');
        }
      });
      try {
        send();
      } catch {
        stop();
        resolve('failed');
      }
    });
  }

  return {
    isSupported: () => true,
    exportFile({ filename, mimeType, content }) {
      const requestId = nextRequestId++;
      return awaitResult(requestId, () =>
        transport.send({
          type: 'share/file',
          requestId,
          filename,
          mimeType,
          content,
        }),
      );
    },
    shareLink(url) {
      const requestId = nextRequestId++;
      return awaitResult(requestId, () =>
        transport.send({ type: 'share/link', requestId, url }),
      );
    },
  };
}

// A replay of a long ride is hundreds of batches over the bridge. The
// timeout is for a host that has gone quiet, not a slow one: every batch of
// the replayed recording restarts it, so a long backlog is never cut off.
const REPLAY_TIMEOUT_MS = 15_000;
// A replay that ended without the host's answer, told apart from the host
// answering that it no longer has the recording.
const NO_ANSWER = Symbol('no answer');

function createNativeRecording(transport: BridgeTransport): RecordingService {
  let nextRequestId = 1;

  function trySend(command: Parameters<BridgeTransport['send']>[0]): boolean {
    try {
      transport.send(command);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Send a request and wait for the event that answers it. `timeoutMs`
   * counts from the request, or from the last event `isProgress` accepts.
   */
  function request<T>(
    send: (requestId: number) => Parameters<BridgeTransport['send']>[0],
    match: (event: PageEvent, requestId: number) => T | undefined,
    fallback: T,
    timeoutMs: number | null,
    isProgress: (event: PageEvent) => boolean = () => false,
  ): Promise<T> {
    const requestId = nextRequestId++;
    return new Promise<T>((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const giveUp = () => {
        stop();
        resolve(fallback);
      };
      const stop = transport.onEvent((event) => {
        const answer = match(event, requestId);
        if (answer === undefined) {
          if (timer !== undefined && timeoutMs !== null && isProgress(event)) {
            clearTimeout(timer);
            timer = setTimeout(giveUp, timeoutMs);
          }
          return;
        }
        if (timer !== undefined) clearTimeout(timer);
        stop();
        resolve(answer);
      });
      if (timeoutMs !== null) timer = setTimeout(giveUp, timeoutMs);
      if (!trySend(send(requestId))) {
        if (timer !== undefined) clearTimeout(timer);
        stop();
        resolve(fallback);
      }
    });
  }

  return {
    isBackgroundCapable: () => true,

    // No timeout: the host may be showing one or two permission prompts,
    // and the recorder reads its own watch until this settles.
    start(recordingId, startedAt) {
      return request(
        (requestId) => ({
          type: 'recording/start',
          requestId,
          recordingId,
          startedAt,
        }),
        (event, requestId) =>
          event.type === 'recording/state' && event.requestId === requestId
            ? event.recording?.recordingId === recordingId
              ? event.recording.mode
              : 'foreground'
            : undefined,
        'foreground',
        null,
      );
    },
    pause(recordingId, at) {
      trySend({ type: 'recording/pause', recordingId, at });
    },
    resume(recordingId, at) {
      trySend({ type: 'recording/resume', recordingId, at });
    },
    stop(recordingId) {
      trySend({ type: 'recording/stop', recordingId });
    },
    acknowledge(recordingId, throughSeq) {
      trySend({ type: 'recording/ack', recordingId, throughSeq });
    },
    sync() {
      return request<RecordingSnapshot | null>(
        (requestId) => ({ type: 'recording/sync', requestId }),
        (event, requestId) =>
          event.type === 'recording/state' && event.requestId === requestId
            ? event.recording
            : undefined,
        null,
        RESPONSE_TIMEOUT_MS,
      );
    },
    replay(recordingId, afterSeq) {
      return request<number | null | typeof NO_ANSWER>(
        (requestId) => ({
          type: 'recording/replay',
          requestId,
          recordingId,
          afterSeq,
        }),
        (event, requestId) =>
          event.type === 'recording/replayed' && event.requestId === requestId
            ? event.isOpen
              ? event.throughSeq
              : null
            : undefined,
        NO_ANSWER,
        REPLAY_TIMEOUT_MS,
        (event) =>
          event.type === 'recording/fixes' && event.recordingId === recordingId,
      ).then((answer) => {
        // Not null: that would tell Finish the host has nothing left, and
        // Finish would then stop the host and delete what it still holds.
        if (answer === NO_ANSWER) {
          throw new Error('The host did not finish the replay');
        }
        return answer;
      });
    },
    onFixes(handler: (batch: RecordedFixBatch) => void) {
      return transport.onEvent((event) => {
        if (event.type !== 'recording/fixes') return;
        handler({
          recordingId: event.recordingId,
          firstSeq: event.firstSeq,
          ...(event.afterSeq !== undefined && { afterSeq: event.afterSeq }),
          fixes: event.fixes,
        });
      });
    },
  };
}

/**
 * Files the app was handed. The host holds the file until a page takes it,
 * so one that launched the app waits for the page to load, and one that
 * arrives while the page runs is announced with `import/ready`.
 */
function createNativeFileImport(transport: BridgeTransport): FileImportService {
  const handlers = new Set<(file: ImportedFile) => void>();
  // Only answers to this page's own takes are accepted.
  const outstanding = new Set<number>();
  let nextRequestId = 1;
  let stopEvents: Unsubscribe | null = null;

  function take(): void {
    const requestId = nextRequestId++;
    outstanding.add(requestId);
    try {
      transport.send({ type: 'import/take', requestId });
    } catch {
      outstanding.delete(requestId);
    }
  }

  function deliver(file: ImportedFile): void {
    for (const handler of [...handlers]) handler(file);
  }

  function onEvent(event: PageEvent): void {
    if (event.type === 'import/ready') {
      take();
      return;
    }
    if (event.type !== 'import/file' && event.type !== 'import/failed') return;
    if (!outstanding.delete(event.requestId)) return;
    if (event.type === 'import/failed') {
      deliver({ status: event.reason, name: event.name });
      return;
    }
    if (!event.file) return;
    const bytes = base64ToBytes(event.file.data);
    deliver(
      bytes
        ? { status: 'ok', name: event.file.name, bytes }
        : { status: 'unreadable', name: event.file.name },
    );
  }

  return {
    onFile(handler) {
      handlers.add(handler);
      if (!stopEvents) {
        stopEvents = transport.onEvent(onEvent);
        take();
      }
      return () => {
        handlers.delete(handler);
        if (handlers.size > 0 || !stopEvents) return;
        stopEvents();
        stopEvents = null;
        outstanding.clear();
      };
    },
  };
}

/** Null when `data` is not base64 (the decoder checked its shape already). */
function base64ToBytes(data: string): Uint8Array | null {
  let binary: string;
  try {
    binary = atob(data);
  } catch {
    return null;
  }
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

/**
 * Services fulfilled by the native host over the bridge. A capability the
 * host does not claim keeps the browser implementation, so a shell that only
 * provides background location still gets the Web Wake Lock and compass.
 */
export function createNativePlatform(
  host: NativeHostInfo,
  transport: BridgeTransport = createReactNativeWebViewTransport(),
): PlatformServices {
  const web = createWebPlatform();
  const geolocation = host.capabilities.geolocation
    ? createNativeGeolocation(transport)
    : web.geolocation;
  return {
    kind: 'native',
    geolocation,
    positions: createPositionWatch(geolocation),
    keepAwake: host.capabilities.keepAwake
      ? createNativeKeepAwake(transport)
      : web.keepAwake,
    heading: host.capabilities.heading
      ? createNativeHeading(transport)
      : web.heading,
    share: host.capabilities.share ? createNativeShare(transport) : web.share,
    haptics: host.capabilities.haptics
      ? createNativeHaptics(transport)
      : web.haptics,
    recording: host.capabilities.backgroundRecording
      ? createNativeRecording(transport)
      : web.recording,
    // An app without `rides` (an older build) leaves them in IndexedDB.
    rides: host.capabilities.rides
      ? createNativeRides(transport, web.rides)
      : web.rides,
    fileImport: host.capabilities.fileImport
      ? createNativeFileImport(transport)
      : web.fileImport,
  };
}
