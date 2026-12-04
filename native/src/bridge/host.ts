// The host side of the page ⇄ app bridge: answers the page's commands with
// device services and streams events back. Pure logic — every device API
// comes in through an adapter, so this runs under vitest with fakes and the
// Expo modules stay in src/adapters/.
//
// The protocol itself is the web app's src/platform/native/protocol.ts,
// imported here through the `@bikemap/platform` alias so the two sides
// cannot drift.

import {
  HAPTIC_EFFECTS,
  MESSAGE_SOURCE,
  PROTOCOL_VERSION,
  isRecordingId,
  isRideId,
  isRideName,
  parseRide,
  type HostCommand,
  type NativeHostInfo,
  type PageEvent,
} from '@bikemap/platform/native/protocol';
import type {
  ExportFile,
  HapticEffect,
  PositionError,
  PositionFix,
  PositionOptions,
} from '@bikemap/platform/types';
import {
  createRecordingController,
  type BackgroundLocationAdapter,
} from '../recording/controller';
import type { RideJournal } from '../recording/journal';
import type { PendingImport } from '../import/incoming-file';
import type { LockScreen } from '../recording/lock-screen';
import type { HostRideStore, RideStoreResult } from '../rides/store';

export type Stop = () => void;

export interface LocationAdapter {
  /**
   * Stream fixes while the app is in the foreground. Resolves once the watch
   * is running; rejects with a PositionError when permission is refused or
   * location services are off.
   *
   * `onError` reports a stream that has ended on its own after starting
   * (permission revoked in Settings, the location service failing). No more
   * fixes follow it; the host decides whether to start another.
   */
  watch(
    options: PositionOptions,
    onFix: (fix: PositionFix) => void,
    onError: (error: PositionError) => void,
  ): Promise<Stop>;
  /** One fix, honouring `maximumAgeMs` with a cached position if there is
   *  one and `timeoutMs` as the GPS budget. Rejects with a PositionError. */
  getCurrent(options: PositionOptions): Promise<PositionFix>;
}

export interface KeepAwakeAdapter {
  activate(): Promise<void>;
  deactivate(): void;
}

export interface HeadingAdapter {
  requestPermission(): Promise<boolean>;
  watch(onHeading: (headingDegrees: number) => void): Promise<Stop>;
}

export interface ShareAdapter {
  /** Resolves once the share sheet has closed; rejects when it could not be
   *  shown or the file could not be written. */
  shareFile(file: ExportFile): Promise<void>;
  shareLink(url: string): Promise<void>;
}

export interface HapticsAdapter {
  /** Rejects when the device cannot play it; the page is never told. */
  play(effect: HapticEffect): Promise<void>;
}

export interface BridgeHostOptions {
  location: LocationAdapter;
  keepAwake: KeepAwakeAdapter;
  heading: HeadingAdapter;
  share: ShareAdapter;
  haptics: HapticsAdapter;
  /** Background ride recording: the journal the location task writes to,
   *  and the task itself. */
  recording: {
    journal: RideJournal;
    location: BackgroundLocationAdapter;
    /** Time and distance on the lock screen while it records. */
    lockScreen?: LockScreen;
  };
  /** The store of record for saved rides. */
  rides: HostRideStore;
  /** Hand one encoded event to the page. */
  deliver: (json: string) => void;
  /** The page's first screen is drawn (`page/ready`): the app may lift its
   *  splash screen. Every document sends it once. */
  onPageReady?: () => void;
  log?: (message: string, detail?: unknown) => void;
}

export interface BridgeHost {
  /** A message from the WebView's `onMessage`. Anything that is not ours, or
   *  is malformed, is ignored. */
  handleMessage(raw: string): void;
  /**
   * The WebView started loading a document (a reload, a navigation, or a
   * fresh web process after the old one was killed): the previous page's
   * watches and holds have no owner any more.
   */
  pageReloaded(): void;
  /** The app came to the foreground (true) or left it. */
  appStateChanged(isActive: boolean): void;
  /**
   * A file the rider opened with the app or shared to it. It waits here
   * until a page takes it (`import/take`): a file that launched the app
   * arrives before the page has loaded.
   */
  fileReceived(file: PendingImport): void;
  dispose(): void;
}

/** What the app announces to the page (`injectedJavaScriptObject.bikemap`). */
export const HOST_INFO: NativeHostInfo = {
  protocolVersion: PROTOCOL_VERSION,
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
};

/** Files waiting for the page. Opening several at once is unusual; past
 *  this the oldest are dropped rather than held without bound. */
export const MAX_PENDING_IMPORTS = 4;

/**
 * The page keeps one watch open at a time. The cap is only there so a page
 * bug that leaks watch ids cannot open GPS subscriptions without bound.
 */
export const MAX_OPEN_WATCHES = 8;

/**
 * A shared file arrives as one JSON string over the bridge. A long ride's GPX
 * is a few megabytes; anything far past that is not something the page
 * generates, and writing it would only fill the cache directory.
 */
export const MAX_SHARED_FILE_CHARS = 32 * 1024 * 1024;

/**
 * How long to wait before restarting a watch whose stream ended after it had
 * produced fixes. The page treats that as a lost signal and expects the watch
 * to carry on, so the host retries at this pace for as long as the page keeps
 * the watch open — one attempt per interval, not a tight loop.
 */
export const WATCH_RESTART_DELAY_MS = 5000;

interface Watch {
  options: PositionOptions;
  stop: Stop | null;
  /** The page ends a watch that fails before its first fix, and keeps one
   *  that fails after (docs/guides/native-shell.md). The host follows suit. */
  hasFix: boolean;
  restartTimer: ReturnType<typeof setTimeout> | null;
}

export function createBridgeHost(options: BridgeHostOptions): BridgeHost {
  const { location, keepAwake, heading, share, haptics, rides, deliver } =
    options;
  const log = options.log ?? (() => {});

  const watches = new Map<number, Watch>();
  let keepAwakeHeld = false;
  let stopHeading: Stop | null = null;
  // Bumped whenever the page goes away. An answer that was started for an
  // earlier page (a slow GPS fix, an open share sheet) must not be delivered
  // to the next one, whose request ids start again from 1.
  let pageGeneration = 0;
  let isDisposed = false;
  // Files are kept across page reloads: they belong to the rider, not to a
  // page, and are handed to whichever page asks first.
  const pendingImports: PendingImport[] = [];

  function send(event: PageEvent): void {
    if (isDisposed) return;
    deliver(
      JSON.stringify({
        source: MESSAGE_SOURCE,
        v: PROTOCOL_VERSION,
        ...event,
      }),
    );
  }

  // Unlike a watch, a recording outlives the page and this host: only the
  // page's `recording/stop` ends it. A launch with one still open picks it
  // up here.
  const recording = createRecordingController({
    journal: options.recording.journal,
    location: options.recording.location,
    lockScreen: options.recording.lockScreen,
    send,
    log,
  });
  void recording.recover();

  /** Deliver only if the page that asked is still the page that is loaded. */
  function answerTo(generation: number, event: PageEvent): void {
    if (generation === pageGeneration) send(event);
  }

  function stopWatch(watch: Watch): void {
    watch.stop?.();
    watch.stop = null;
    if (watch.restartTimer !== null) {
      clearTimeout(watch.restartTimer);
      watch.restartTimer = null;
    }
  }

  /** The watch's stream is not running: it failed to start, or ended. */
  function failWatch(
    watchId: number,
    watch: Watch,
    error: PositionError,
  ): void {
    if (watches.get(watchId) !== watch) return;
    stopWatch(watch);
    send({ type: 'geolocation/error', watchId, error });
    // The page gives up on a watch that is refused permission, or that fails
    // before its first fix; the host must not keep an entry it will never
    // feed. Past the first fix the page reads the same error as a lost
    // signal and waits for the watch to resume, so the host has to resume it.
    if (error.code === 'permission-denied' || !watch.hasFix) {
      watches.delete(watchId);
      return;
    }
    watch.restartTimer = setTimeout(() => {
      watch.restartTimer = null;
      if (watches.get(watchId) === watch) void startWatch(watchId, watch);
    }, WATCH_RESTART_DELAY_MS);
  }

  async function startWatch(watchId: number, watch: Watch): Promise<void> {
    // Identifies this stream among the watch's restarts: a stream that was
    // stopped must not be able to fail, or feed, the one that replaced it.
    let isCurrent = true;
    try {
      const stop = await location.watch(
        watch.options,
        (fix) => {
          if (!isCurrent || watches.get(watchId) !== watch) return;
          watch.hasFix = true;
          send({ type: 'geolocation/fix', watchId, fix });
        },
        (error) => {
          if (!isCurrent) return;
          isCurrent = false;
          failWatch(watchId, watch, asPositionError(error));
        },
      );
      const stopStream = () => {
        isCurrent = false;
        stop();
      };
      // The page may have cleared the watch (or gone away) while the
      // permission prompt was up, or the stream may already have failed.
      if (!isCurrent || watches.get(watchId) !== watch) {
        stopStream();
        return;
      }
      watch.stop = stopStream;
    } catch (error) {
      if (!isCurrent) return;
      isCurrent = false;
      failWatch(watchId, watch, asPositionError(error));
    }
  }

  /**
   * Answer a ride request whatever happens: a store that throws is answered
   * as a storage failure, which the page reads as "no answer" without
   * waiting for its timeout. A write still completes if the page reloads;
   * only its answer is dropped.
   */
  function answerRides(
    requestId: number,
    work: Promise<PageEvent | RideStoreResult>,
  ): void {
    const generation = pageGeneration;
    work.then(
      (answer) =>
        answerTo(
          generation,
          'type' in answer
            ? answer
            : { type: 'rides/result', requestId, ...answer },
        ),
      (error) => {
        log('Ride storage failed', error);
        answerTo(generation, {
          type: 'rides/result',
          requestId,
          ok: false,
          error: 'storage',
        });
      },
    );
  }

  function handle(command: DecodedCommand): void {
    switch (command.type) {
      case 'geolocation/watch': {
        const existing = watches.get(command.watchId);
        if (existing) {
          stopWatch(existing);
          watches.delete(command.watchId);
        }
        if (watches.size >= MAX_OPEN_WATCHES) {
          send({
            type: 'geolocation/error',
            watchId: command.watchId,
            error: {
              code: 'unavailable',
              message: 'Too many location watches are open',
            },
          });
          return;
        }
        const watch: Watch = {
          options: command.options,
          stop: null,
          hasFix: false,
          restartTimer: null,
        };
        watches.set(command.watchId, watch);
        void startWatch(command.watchId, watch);
        return;
      }
      case 'geolocation/clearWatch': {
        const watch = watches.get(command.watchId);
        if (!watch) return;
        stopWatch(watch);
        watches.delete(command.watchId);
        return;
      }
      case 'geolocation/getCurrent': {
        const { requestId } = command;
        const generation = pageGeneration;
        location.getCurrent(command.options).then(
          (fix) =>
            answerTo(generation, {
              type: 'geolocation/current',
              requestId,
              fix,
            }),
          (error) =>
            answerTo(generation, {
              type: 'geolocation/currentError',
              requestId,
              error: asPositionError(error),
            }),
        );
        return;
      }
      case 'keepAwake/acquire':
        if (keepAwakeHeld) return;
        keepAwakeHeld = true;
        keepAwake.activate().catch((error) => log('Keep awake failed', error));
        return;
      case 'keepAwake/release':
        if (!keepAwakeHeld) return;
        keepAwakeHeld = false;
        keepAwake.deactivate();
        return;
      case 'heading/requestPermission': {
        const { requestId } = command;
        const generation = pageGeneration;
        heading.requestPermission().then(
          (granted) =>
            answerTo(generation, {
              type: 'heading/permission',
              requestId,
              granted,
            }),
          () =>
            answerTo(generation, {
              type: 'heading/permission',
              requestId,
              granted: false,
            }),
        );
        return;
      }
      case 'heading/watch': {
        if (stopHeading) return;
        // Mark it taken synchronously so a second watch command while the
        // sensor starts does not open two streams. `current` is this watch's
        // identity: readings and the late resolution below check it, so a
        // watch that was cleared (or replaced) while starting stays silent.
        let current: Stop = () => {};
        stopHeading = current;
        heading
          .watch((headingDegrees) => {
            if (stopHeading === current) {
              send({ type: 'heading/reading', headingDegrees });
            }
          })
          .then((stop) => {
            if (stopHeading !== current) {
              stop();
              return;
            }
            current = stop;
            stopHeading = stop;
          })
          .catch((error) => {
            log('Heading unavailable', error);
            if (stopHeading === current) stopHeading = null;
          });
        return;
      }
      case 'heading/clearWatch':
        stopHeading?.();
        stopHeading = null;
        return;
      case 'share/file': {
        const { requestId, filename, mimeType, content } = command;
        answerShare(
          requestId,
          share.shareFile({ filename, mimeType, content }),
        );
        return;
      }
      case 'share/link':
        answerShare(command.requestId, share.shareLink(command.url));
        return;
      case 'page/ready':
        options.onPageReady?.();
        return;
      case 'haptics/play':
        haptics.play(command.effect).catch((error: unknown) => {
          log('Haptic failed', error);
        });
        return;
      case 'recording/start':
      case 'recording/pause':
      case 'recording/resume':
      case 'recording/stop':
      case 'recording/ack':
      case 'recording/sync':
      case 'recording/replay':
        recording.handle(command);
        return;
      case 'import/take': {
        const { requestId } = command;
        const next = pendingImports.shift();
        if (!next) {
          send({ type: 'import/file', requestId, file: null });
        } else if (next.kind === 'file') {
          send({ type: 'import/file', requestId, file: next.file });
        } else {
          send({
            type: 'import/failed',
            requestId,
            name: next.name,
            reason: next.reason,
          });
        }
        if (pendingImports.length > 0) send({ type: 'import/ready' });
        return;
      }
      case 'rides/list': {
        const { requestId } = command;
        answerRides(
          requestId,
          rides.list().then(({ rides: summaries, deletedIds }) => ({
            type: 'rides/listed' as const,
            requestId,
            rides: summaries,
            deletedIds,
          })),
        );
        return;
      }
      case 'rides/load': {
        const { requestId } = command;
        answerRides(
          requestId,
          rides.load(command.rideId).then((ride) => ({
            type: 'rides/loaded' as const,
            requestId,
            ride,
          })),
        );
        return;
      }
      case 'rides/save':
        answerRides(
          command.requestId,
          rides.save(command.ride, command.ifAbsent === true),
        );
        return;
      case 'rides/rename':
        answerRides(
          command.requestId,
          rides.rename(command.rideId, command.name),
        );
        return;
      case 'rides/delete':
        answerRides(command.requestId, rides.delete(command.rideId));
        return;
      case 'rides/invalid':
        send({
          type: 'rides/result',
          requestId: command.requestId,
          ok: false,
          error: 'invalid',
        });
        return;
    }
  }

  // The page has no timeout on a share (a sheet stays open as long as the
  // rider likes), so every request is answered, whatever happens.
  function answerShare(requestId: number, shared: Promise<void>): void {
    const generation = pageGeneration;
    shared.then(
      () => answerTo(generation, { type: 'share/result', requestId, ok: true }),
      (error) => {
        log('Share failed', error);
        answerTo(generation, { type: 'share/result', requestId, ok: false });
      },
    );
  }

  function releaseEverything(): void {
    pageGeneration += 1;
    for (const watch of watches.values()) stopWatch(watch);
    watches.clear();
    stopHeading?.();
    stopHeading = null;
    if (keepAwakeHeld) {
      keepAwakeHeld = false;
      keepAwake.deactivate();
    }
  }

  return {
    handleMessage(raw) {
      if (isDisposed) return;
      const command = decodeCommand(raw);
      if (command) handle(command);
    },
    pageReloaded() {
      if (isDisposed) return;
      releaseEverything();
      recording.pageReloaded();
    },
    appStateChanged(isActive) {
      if (isDisposed) return;
      recording.setAppActive(isActive);
    },
    fileReceived(file) {
      if (isDisposed) return;
      pendingImports.push(file);
      if (pendingImports.length > MAX_PENDING_IMPORTS) pendingImports.shift();
      // A page that is not listening yet takes it when it starts to.
      send({ type: 'import/ready' });
    },
    dispose() {
      if (isDisposed) return;
      releaseEverything();
      recording.dispose();
      isDisposed = true;
    },
  };
}

// ---------------------------------------------------------------------------
// Decoding. The page validates what the host sends it; the host does the same
// in the other direction, so a page bug (or a message from something else on
// the channel) is dropped here rather than thrown from an adapter.

type Dict = Record<string, unknown>;

function isDict(value: unknown): value is Dict {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value);
}

function isOptionalDurationMs(value: unknown): value is number | undefined {
  return (
    value === undefined ||
    (typeof value === 'number' && Number.isFinite(value) && value >= 0)
  );
}

function parseOptions(value: unknown): PositionOptions | null {
  // The page always sends options, but an absent member is the same request.
  if (value === undefined) return {};
  if (!isDict(value)) return null;
  const { highAccuracy, maximumAgeMs, timeoutMs } = value;
  if (highAccuracy !== undefined && typeof highAccuracy !== 'boolean') {
    return null;
  }
  if (!isOptionalDurationMs(maximumAgeMs) || !isOptionalDurationMs(timeoutMs)) {
    return null;
  }
  return { highAccuracy, maximumAgeMs, timeoutMs };
}

function isTime(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function isSeq(value: unknown): value is number {
  return isId(value) && value >= 0;
}

/**
 * A ride request whose ride or name failed validation. It is still
 * answered (with `invalid`), so the page keeps its copy at once instead of
 * waiting out a timeout.
 */
interface InvalidRideRequest {
  type: 'rides/invalid';
  requestId: number;
}

type DecodedCommand = HostCommand | InvalidRideRequest;

function parseCommand(message: Dict): DecodedCommand | null {
  switch (message.type) {
    case 'page/ready':
      return { type: message.type };
    case 'haptics/play':
      if (!HAPTIC_EFFECTS.includes(message.effect as HapticEffect)) {
        return null;
      }
      return { type: message.type, effect: message.effect as HapticEffect };
    case 'geolocation/watch': {
      const options = parseOptions(message.options);
      if (!isId(message.watchId) || !options) return null;
      return { type: message.type, watchId: message.watchId, options };
    }
    case 'geolocation/clearWatch':
      if (!isId(message.watchId)) return null;
      return { type: message.type, watchId: message.watchId };
    case 'geolocation/getCurrent': {
      const options = parseOptions(message.options);
      if (!isId(message.requestId) || !options) return null;
      return { type: message.type, requestId: message.requestId, options };
    }
    case 'keepAwake/acquire':
    case 'keepAwake/release':
    case 'heading/watch':
    case 'heading/clearWatch':
      return { type: message.type };
    case 'heading/requestPermission':
      if (!isId(message.requestId)) return null;
      return { type: message.type, requestId: message.requestId };
    case 'share/file': {
      const { requestId, filename, mimeType, content } = message;
      if (
        !isId(requestId) ||
        typeof filename !== 'string' ||
        typeof mimeType !== 'string' ||
        typeof content !== 'string' ||
        content.length > MAX_SHARED_FILE_CHARS
      ) {
        return null;
      }
      return { type: message.type, requestId, filename, mimeType, content };
    }
    case 'share/link':
      if (!isId(message.requestId) || typeof message.url !== 'string') {
        return null;
      }
      return {
        type: message.type,
        requestId: message.requestId,
        url: message.url,
      };
    case 'recording/start': {
      const { requestId, recordingId, startedAt } = message;
      if (
        !isId(requestId) ||
        !isRecordingId(recordingId) ||
        !isTime(startedAt)
      ) {
        return null;
      }
      return { type: message.type, requestId, recordingId, startedAt };
    }
    case 'recording/pause':
    case 'recording/resume': {
      const { recordingId, at } = message;
      if (!isRecordingId(recordingId) || !isTime(at)) return null;
      return { type: message.type, recordingId, at };
    }
    case 'recording/stop':
      if (!isRecordingId(message.recordingId)) return null;
      return { type: message.type, recordingId: message.recordingId };
    case 'recording/ack': {
      const { recordingId, throughSeq } = message;
      if (!isRecordingId(recordingId) || !isSeq(throughSeq)) return null;
      return { type: message.type, recordingId, throughSeq };
    }
    case 'recording/sync':
      if (!isId(message.requestId)) return null;
      return { type: message.type, requestId: message.requestId };
    case 'recording/replay': {
      const { requestId, recordingId, afterSeq } = message;
      if (!isId(requestId) || !isRecordingId(recordingId) || !isSeq(afterSeq)) {
        return null;
      }
      return { type: message.type, requestId, recordingId, afterSeq };
    }
    case 'rides/list':
    case 'import/take':
      if (!isId(message.requestId)) return null;
      return { type: message.type, requestId: message.requestId };
    case 'rides/load':
    case 'rides/delete': {
      const { requestId, rideId } = message;
      if (!isId(requestId)) return null;
      if (!isRideId(rideId)) return { type: 'rides/invalid', requestId };
      return { type: message.type, requestId, rideId };
    }
    case 'rides/save': {
      const { requestId, ifAbsent } = message;
      if (!isId(requestId)) return null;
      const ride = parseRide(message.ride);
      if (!ride || (ifAbsent !== undefined && typeof ifAbsent !== 'boolean')) {
        return { type: 'rides/invalid', requestId };
      }
      return ifAbsent === undefined
        ? { type: message.type, requestId, ride }
        : { type: message.type, requestId, ride, ifAbsent };
    }
    case 'rides/rename': {
      const { requestId, rideId, name } = message;
      if (!isId(requestId)) return null;
      if (!isRideId(rideId) || !isRideName(name) || name.trim() === '') {
        return { type: 'rides/invalid', requestId };
      }
      return { type: message.type, requestId, rideId, name };
    }
    default:
      return null;
  }
}

/** Parse a message from the page. Null for anything that is not ours. */
export function decodeCommand(raw: unknown): DecodedCommand | null {
  let data: unknown = raw;
  if (typeof raw === 'string') {
    try {
      data = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!isDict(data)) return null;
  if (data.source !== MESSAGE_SOURCE || data.v !== PROTOCOL_VERSION) {
    return null;
  }
  return parseCommand(data);
}

const ERROR_CODES: readonly PositionError['code'][] = [
  'permission-denied',
  'unavailable',
  'timeout',
];

function asPositionError(error: unknown): PositionError {
  if (
    isDict(error) &&
    ERROR_CODES.includes(error.code as PositionError['code'])
  ) {
    return {
      code: error.code as PositionError['code'],
      message: typeof error.message === 'string' ? error.message : '',
    };
  }
  return {
    code: 'unavailable',
    message: error instanceof Error ? error.message : String(error),
  };
}
