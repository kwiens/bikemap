/**
 * The message protocol between this page and a native host (the Expo shell)
 * that embeds it in a React Native WebView.
 *
 * Every message is a JSON object tagged `source: 'bikemap'` and `v` (the
 * protocol version) so it can share a channel with anything else the host
 * posts. The page sends `HostCommand`s; the host answers with `PageEvent`s.
 * Both sides are documented for the native implementer in
 * docs/guides/native-shell.md — change this file and that guide together.
 */

import type {
  HapticEffect,
  PositionError,
  PositionErrorCode,
  PositionFix,
  PositionOptions,
  RecordingMode,
  RecordingPause,
  RecordingSnapshot,
  RecordingStatus,
  RecordedRide,
  RideStats,
  RideSummary,
  StoredRidePoint,
} from '../types';

export const PROTOCOL_VERSION = 1;
export const MESSAGE_SOURCE = 'bikemap';

/** Which services the host fulfils. Anything false falls back to the Web API. */
export interface NativeCapabilities {
  geolocation: boolean;
  keepAwake: boolean;
  heading: boolean;
  /** Share sheet for GPX files and links. Added after v1 shipped its first
   *  hosts, so it is optional and defaults to off. */
  share?: boolean;
  /** The host records a ride while the page cannot run (screen off, app in
   *  the background, web process killed) and replays the fixes. Optional for
   *  the same reason as `share`. */
  backgroundRecording?: boolean;
  /** The host is the store of record for saved rides (`rides/*`). Optional
   *  for the same reason as `share`: without it the page keeps rides in
   *  IndexedDB only. */
  rides?: boolean;
  /** The host plays `haptics/play`. Optional for the same reason as `share`:
   *  without it the page simply plays nothing. */
  haptics?: boolean;
  /** The app receives files (a GPX opened with it or shared to it) and
   *  hands them to the page (`import/*`). Optional for the same reason as
   *  `share`: without it nothing arrives. */
  fileImport?: boolean;
}

/**
 * Why the page wants a haptic, not how it should feel: the host picks the
 * pattern (docs/guides/native-shell.md, Haptics). The host validates
 * `haptics/play` against this list; the page never decodes one, so its only
 * consumer is `native/`, which Knip does not analyse.
 *
 * @public
 */
export const HAPTIC_EFFECTS: readonly HapticEffect[] = [
  'selection',
  'success',
  'warning',
];

/**
 * Supplied through injectedJavaScriptObject.bikemap (preferred on Android),
 * or the legacy __bikemapNative global. It must be available before the first
 * device action; merely rendering the page does not select a backend.
 */
export interface NativeHostInfo {
  protocolVersion: number;
  capabilities: NativeCapabilities;
}

interface Envelope {
  source: typeof MESSAGE_SOURCE;
  v: number;
}

/** Page → host. */
export type HostCommand =
  /**
   * The page's first screen is drawn: the map has rendered, or a page with
   * no map has mounted. Sent once per document, to any shell (the host may
   * hold its splash screen until it arrives). No reply.
   */
  | { type: 'page/ready' }
  | { type: 'geolocation/watch'; watchId: number; options: PositionOptions }
  | { type: 'geolocation/clearWatch'; watchId: number }
  | {
      type: 'geolocation/getCurrent';
      requestId: number;
      options: PositionOptions;
    }
  | { type: 'keepAwake/acquire' }
  | { type: 'keepAwake/release' }
  | { type: 'heading/requestPermission'; requestId: number }
  | { type: 'heading/watch' }
  | { type: 'heading/clearWatch' }
  | {
      type: 'share/file';
      requestId: number;
      filename: string;
      mimeType: string;
      content: string;
    }
  | { type: 'share/link'; requestId: number; url: string }
  /** Only to a host claiming `haptics`. No reply. */
  | { type: 'haptics/play'; effect: HapticEffect }
  // Ride recording. Separate from `geolocation/watch`, which the location
  // marker also holds: only these say that a ride is being recorded.
  | {
      type: 'recording/start';
      requestId: number;
      recordingId: string;
      startedAt: number;
    }
  | { type: 'recording/pause'; recordingId: string; at: number }
  | { type: 'recording/resume'; recordingId: string; at: number }
  | { type: 'recording/stop'; recordingId: string }
  /** The page has saved every fix up to `throughSeq`; the host may drop them. */
  | { type: 'recording/ack'; recordingId: string; throughSeq: number }
  /** What recording does the host have open? */
  | { type: 'recording/sync'; requestId: number }
  /** Send every stored fix after `afterSeq`, then `recording/replayed`. */
  | {
      type: 'recording/replay';
      requestId: number;
      recordingId: string;
      afterSeq: number;
    }
  // Saved rides. Every request is answered once, with its requestId.
  | { type: 'rides/list'; requestId: number }
  | { type: 'rides/load'; requestId: number; rideId: string }
  /** `ifAbsent`: keep the host's copy if it has one. The page's copy-up of
   *  rides from IndexedDB sets it, so a stale mirror never overwrites a ride
   *  renamed on the host. */
  | {
      type: 'rides/save';
      requestId: number;
      ride: RecordedRide;
      ifAbsent?: boolean;
    }
  | { type: 'rides/rename'; requestId: number; rideId: string; name: string }
  | { type: 'rides/delete'; requestId: number; rideId: string }
  /** Hand over the file waiting for the page, if any. Sent once the page
   *  can show one (a file that launched the app is already waiting), and
   *  again after every `import/ready`. */
  | { type: 'import/take'; requestId: number };

/** Why a ride request failed. */
export type RideStoreError = 'not-found' | 'invalid' | 'storage';

/** Host → page. */
export type PageEvent =
  | { type: 'geolocation/fix'; watchId: number; fix: PositionFix }
  | { type: 'geolocation/error'; watchId: number; error: PositionError }
  | { type: 'geolocation/current'; requestId: number; fix: PositionFix }
  | {
      type: 'geolocation/currentError';
      requestId: number;
      error: PositionError;
    }
  | { type: 'heading/reading'; headingDegrees: number }
  | { type: 'heading/permission'; requestId: number; granted: boolean }
  /** `ok` is false when sharing failed. A sheet the rider dismissed is not a
   *  failure: the platforms cannot reliably tell it from a completed share. */
  | { type: 'share/result'; requestId: number; ok: boolean }
  /** Answers `start` and `sync`: the host's recording, or null when none is
   *  open (or the start was cancelled). */
  | {
      type: 'recording/state';
      requestId: number;
      recording: RecordingSnapshot | null;
    }
  /**
   * Consecutive stored fixes: `fixes[i]` has sequence number `firstSeq + i`.
   * A fix the page cannot parse decodes as null; its number is still used.
   * `afterSeq` (optional): the host holds nothing numbered between it and
   * `firstSeq`, so the page may apply the batch past those numbers.
   */
  | {
      type: 'recording/fixes';
      recordingId: string;
      firstSeq: number;
      afterSeq?: number;
      fixes: Array<PositionFix | null>;
    }
  /** A replay is complete: every stored fix through `throughSeq` was sent
   *  before this. `isOpen` is false when the recording no longer exists. */
  | {
      type: 'recording/replayed';
      requestId: number;
      recordingId: string;
      throughSeq: number;
      isOpen: boolean;
    }
  /** Every ride the host holds, and the ids it deleted (tombstones), so the
   *  page can tell a ride the rider deleted from one the host never had. */
  | {
      type: 'rides/listed';
      requestId: number;
      rides: RideSummary[];
      deletedIds: string[];
    }
  /** Null when the host has no such ride. */
  | { type: 'rides/loaded'; requestId: number; ride: RecordedRide | null }
  /** Answers `save`, `rename` and `delete`. */
  | {
      type: 'rides/result';
      requestId: number;
      ok: boolean;
      error?: RideStoreError;
    }
  /** A file is waiting: the page asks for it with `import/take`. Carries
   *  nothing, so a page that is not listening loses nothing. */
  | { type: 'import/ready' }
  /** Answers `import/take`: the file, its bytes in base64, or null when
   *  nothing is waiting (another take already had it). */
  | { type: 'import/file'; requestId: number; file: IncomingFile | null }
  /** Answers `import/take` for a file the app would not or could not read.
   *  The page tells the rider; the bytes never cross the bridge. */
  | {
      type: 'import/failed';
      requestId: number;
      name: string;
      reason: ImportFailure;
    };

/** A file handed to the app, as it crosses the bridge. */
export interface IncomingFile {
  /** The file's name as the sender gave it: display only. */
  name: string;
  /** The bytes, base64. Never more than MAX_IMPORT_BYTES decoded. */
  data: string;
}

/** `too-large`: past MAX_IMPORT_BYTES, so it was never read.
 *  `unreadable`: the app could not open it. */
export type ImportFailure = 'too-large' | 'unreadable';

export type HostCommandMessage = Envelope & HostCommand;

export function encodeCommand(command: HostCommand): string {
  const message: HostCommandMessage = {
    source: MESSAGE_SOURCE,
    v: PROTOCOL_VERSION,
    ...command,
  };
  return JSON.stringify(message);
}

// ---------------------------------------------------------------------------
// Decoding. Each event's payload is checked field by field: a host bug (a fix
// without coordinates, a string where a number should be) must be dropped
// here, not thrown from the location marker or written into a ride.

type Dict = Record<string, unknown>;

function isDict(value: unknown): value is Dict {
  return typeof value === 'object' && value !== null;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isNullableNumber(value: unknown): value is number | null {
  return value === null || isFiniteNumber(value);
}

function isSeq(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** Recording ids are page-generated UUIDs; the bound only stops a garbage
 *  string from being echoed into storage. */
export const MAX_RECORDING_ID_LENGTH = 64;

export function isRecordingId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_RECORDING_ID_LENGTH
  );
}

// ---------------------------------------------------------------------------
// Saved rides. Both sides validate a ride with these: the host before it
// stores one, the page before it shows one.

/** Ride ids are page-generated UUIDs; older ones were other short strings. */
export const MAX_RIDE_ID_LENGTH = 64;
export const MAX_RIDE_NAME_LENGTH = 200;
/** About 70 hours at one fix a second: past anything recorded, short of a
 *  payload that would only fill the disk. */
export const MAX_RIDE_POINTS = 250_000;

export function isRideId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_RIDE_ID_LENGTH
  );
}

export function isRideName(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX_RIDE_NAME_LENGTH;
}

const RIDE_STAT_KEYS: readonly (keyof RideStats)[] = [
  'distance',
  'elapsedTime',
  'movingTime',
  'avgSpeed',
  'maxSpeed',
  'elevationGain',
  'elevationLoss',
  'elevationMin',
  'elevationMax',
];

function parseRideStats(value: unknown): RideStats | null {
  if (!isDict(value)) return null;
  const stats = {} as RideStats;
  for (const key of RIDE_STAT_KEYS) {
    const stat = value[key];
    if (!isFiniteNumber(stat)) return null;
    stats[key] = stat;
  }
  return stats;
}

function parseStoredPoint(value: unknown): StoredRidePoint | null {
  if (!isDict(value)) return null;
  const { lng, lat, altitude, timestamp, segmentStart } = value;
  if (
    !isFiniteNumber(lng) ||
    !isFiniteNumber(lat) ||
    Math.abs(lng) > 180 ||
    Math.abs(lat) > 90 ||
    !isNullableNumber(altitude) ||
    !isFiniteNumber(timestamp) ||
    (segmentStart !== undefined && typeof segmentStart !== 'boolean')
  ) {
    return null;
  }
  const point: StoredRidePoint = { lng, lat, altitude, timestamp };
  if (segmentStart) point.segmentStart = true;
  return point;
}

export function parseRideSummary(value: unknown): RideSummary | null {
  if (!isDict(value)) return null;
  const { id, name, startTime } = value;
  const stats = parseRideStats(value.stats);
  if (!isRideId(id) || !isRideName(name) || !isFiniteNumber(startTime)) {
    return null;
  }
  if (!stats) return null;
  return { id, name, startTime, stats };
}

/** A complete saved ride, or null if any part of it is malformed. */
export function parseRide(value: unknown): RecordedRide | null {
  const summary = parseRideSummary(value);
  if (!summary || !isDict(value)) return null;
  const { endTime, points, bounds } = value;
  if (
    !isFiniteNumber(endTime) ||
    !Array.isArray(points) ||
    points.length > MAX_RIDE_POINTS ||
    !Array.isArray(bounds) ||
    bounds.length !== 4 ||
    !bounds.every(isFiniteNumber)
  ) {
    return null;
  }
  const parsedPoints: StoredRidePoint[] = [];
  for (const raw of points) {
    const point = parseStoredPoint(raw);
    if (!point) return null;
    parsedPoints.push(point);
  }
  return {
    ...summary,
    endTime,
    points: parsedPoints,
    bounds: bounds as [number, number, number, number],
  };
}

// ---------------------------------------------------------------------------
// Launch actions: what a home-screen shortcut opens the map to do, as
// `?action=` on the page's address. The app's shortcuts (native/shortcuts.json,
// checked against this list) and the page (src/utils/launch-action.ts) both
// take them from here.

export const LAUNCH_ACTIONS = ['record', 'trails-near-me'] as const;
export type LaunchAction = (typeof LAUNCH_ACTIONS)[number];

export function isLaunchAction(value: unknown): value is LaunchAction {
  return LAUNCH_ACTIONS.includes(value as LaunchAction);
}

// ---------------------------------------------------------------------------
// Imported files. The host enforces the byte bound before it reads anything;
// the page checks it again, since the bridge is the only thing between them.

/**
 * The largest file the app hands the page. A GPX of a long day with every
 * sensor field is a few megabytes; the file crosses the bridge as one
 * injected string (a third larger in base64), and nothing a rider means to
 * open as a track is bigger than this.
 */
export const MAX_IMPORT_BYTES = 5 * 1024 * 1024;
/** Names come from the sending app or the file system. */
export const MAX_IMPORT_NAME_LENGTH = 200;

const IMPORT_FAILURES: readonly ImportFailure[] = ['too-large', 'unreadable'];
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

/** The base64 length of `bytes` bytes, padding included. */
export function base64Length(bytes: number): number {
  return Math.ceil(bytes / 3) * 4;
}

export function isImportName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_IMPORT_NAME_LENGTH
  );
}

/** A file as it crossed the bridge, or null when it is not one we accept. */
export function parseIncomingFile(value: unknown): IncomingFile | null {
  if (!isDict(value)) return null;
  const { name, data } = value;
  if (
    !isImportName(name) ||
    typeof data !== 'string' ||
    data.length === 0 ||
    data.length > base64Length(MAX_IMPORT_BYTES) ||
    data.length % 4 !== 0 ||
    !BASE64.test(data)
  ) {
    return null;
  }
  return { name, data };
}

const RIDE_STORE_ERRORS: readonly RideStoreError[] = [
  'not-found',
  'invalid',
  'storage',
];

const ERROR_CODES: readonly PositionErrorCode[] = [
  'permission-denied',
  'unavailable',
  'timeout',
];

function parseFix(value: unknown): PositionFix | null {
  if (!isDict(value)) return null;
  if (
    !isFiniteNumber(value.lng) ||
    !isFiniteNumber(value.lat) ||
    !isFiniteNumber(value.accuracy) ||
    !isFiniteNumber(value.timestamp) ||
    !isNullableNumber(value.altitude) ||
    !isNullableNumber(value.altitudeAccuracy) ||
    !isNullableNumber(value.speed) ||
    !isNullableNumber(value.heading)
  ) {
    return null;
  }
  if (
    Math.abs(value.lng) > 180 ||
    Math.abs(value.lat) > 90 ||
    value.accuracy < 0 ||
    value.timestamp < 0
  ) {
    return null;
  }
  return {
    lng: value.lng,
    lat: value.lat,
    accuracy: value.accuracy,
    altitude: value.altitude,
    altitudeAccuracy: value.altitudeAccuracy,
    speed: value.speed,
    heading: value.heading,
    timestamp: value.timestamp,
  };
}

function parseError(value: unknown): PositionError | null {
  if (!isDict(value)) return null;
  if (!ERROR_CODES.includes(value.code as PositionErrorCode)) return null;
  return {
    code: value.code as PositionErrorCode,
    message: typeof value.message === 'string' ? value.message : '',
  };
}

const RECORDING_STATUSES: readonly RecordingStatus[] = [
  'recording',
  'paused',
  'interrupted',
];
const RECORDING_MODES: readonly RecordingMode[] = ['background', 'foreground'];

function parsePause(value: unknown): RecordingPause | null {
  if (!isDict(value) || !isFiniteNumber(value.startedAt)) return null;
  if (value.endedAt !== null && !isFiniteNumber(value.endedAt)) return null;
  return { startedAt: value.startedAt, endedAt: value.endedAt };
}

function parseRecording(value: unknown): RecordingSnapshot | null {
  if (!isDict(value)) return null;
  const { recordingId, status, mode, startedAt, lastSeq, ackedSeq } = value;
  if (
    !isRecordingId(recordingId) ||
    !RECORDING_STATUSES.includes(status as RecordingStatus) ||
    !RECORDING_MODES.includes(mode as RecordingMode) ||
    !isFiniteNumber(startedAt) ||
    !isSeq(lastSeq) ||
    !isSeq(ackedSeq) ||
    typeof value.isTruncated !== 'boolean' ||
    !Array.isArray(value.pauses)
  ) {
    return null;
  }
  const pauses: RecordingPause[] = [];
  for (const raw of value.pauses) {
    const pause = parsePause(raw);
    if (!pause) return null;
    pauses.push(pause);
  }
  return {
    recordingId,
    status: status as RecordingStatus,
    mode: mode as RecordingMode,
    startedAt,
    lastSeq,
    ackedSeq,
    pauses,
    isTruncated: value.isTruncated,
  };
}

function parseEvent(message: Dict): PageEvent | null {
  switch (message.type) {
    case 'geolocation/fix': {
      const fix = parseFix(message.fix);
      if (!isFiniteNumber(message.watchId) || !fix) return null;
      return { type: 'geolocation/fix', watchId: message.watchId, fix };
    }
    case 'geolocation/error': {
      const error = parseError(message.error);
      if (!isFiniteNumber(message.watchId) || !error) return null;
      return { type: 'geolocation/error', watchId: message.watchId, error };
    }
    case 'geolocation/current': {
      const fix = parseFix(message.fix);
      if (!isFiniteNumber(message.requestId) || !fix) return null;
      return {
        type: 'geolocation/current',
        requestId: message.requestId,
        fix,
      };
    }
    case 'geolocation/currentError': {
      const error = parseError(message.error);
      if (!isFiniteNumber(message.requestId) || !error) return null;
      return {
        type: 'geolocation/currentError',
        requestId: message.requestId,
        error,
      };
    }
    case 'heading/reading':
      if (!isFiniteNumber(message.headingDegrees)) return null;
      return {
        type: 'heading/reading',
        headingDegrees: message.headingDegrees,
      };
    case 'heading/permission':
      if (
        !isFiniteNumber(message.requestId) ||
        typeof message.granted !== 'boolean'
      ) {
        return null;
      }
      return {
        type: 'heading/permission',
        requestId: message.requestId,
        granted: message.granted,
      };
    case 'share/result':
      if (
        !isFiniteNumber(message.requestId) ||
        typeof message.ok !== 'boolean'
      ) {
        return null;
      }
      return {
        type: 'share/result',
        requestId: message.requestId,
        ok: message.ok,
      };
    case 'recording/state': {
      const { requestId } = message;
      if (!isFiniteNumber(requestId)) return null;
      if (message.recording === null) {
        return { type: 'recording/state', requestId, recording: null };
      }
      const recording = parseRecording(message.recording);
      if (!recording) return null;
      return { type: 'recording/state', requestId, recording };
    }
    case 'recording/fixes': {
      const { recordingId, firstSeq, afterSeq } = message;
      if (
        !isRecordingId(recordingId) ||
        !isSeq(firstSeq) ||
        firstSeq < 1 ||
        !Array.isArray(message.fixes)
      ) {
        return null;
      }
      // A bad `afterSeq` is dropped, not the batch: without it the page
      // treats skipped numbers as lost and asks for them again.
      const hasAfterSeq = isSeq(afterSeq) && afterSeq < firstSeq;
      return {
        type: 'recording/fixes',
        recordingId,
        firstSeq,
        ...(hasAfterSeq && { afterSeq }),
        fixes: message.fixes.map(parseFix),
      };
    }
    case 'recording/replayed': {
      const { requestId, recordingId, throughSeq, isOpen } = message;
      if (
        !isFiniteNumber(requestId) ||
        !isRecordingId(recordingId) ||
        !isSeq(throughSeq) ||
        typeof isOpen !== 'boolean'
      ) {
        return null;
      }
      return {
        type: 'recording/replayed',
        requestId,
        recordingId,
        throughSeq,
        isOpen,
      };
    }
    case 'rides/listed': {
      const { requestId } = message;
      if (
        !isFiniteNumber(requestId) ||
        !Array.isArray(message.rides) ||
        !Array.isArray(message.deletedIds)
      ) {
        return null;
      }
      // A malformed entry is dropped, not the list: one bad summary must not
      // hide every other ride.
      const rides: RideSummary[] = [];
      for (const raw of message.rides) {
        const summary = parseRideSummary(raw);
        if (summary) rides.push(summary);
      }
      return {
        type: 'rides/listed',
        requestId,
        rides,
        deletedIds: message.deletedIds.filter(isRideId),
      };
    }
    case 'rides/loaded': {
      const { requestId } = message;
      if (!isFiniteNumber(requestId)) return null;
      if (message.ride === null) {
        return { type: 'rides/loaded', requestId, ride: null };
      }
      const ride = parseRide(message.ride);
      if (!ride) return null;
      return { type: 'rides/loaded', requestId, ride };
    }
    case 'rides/result': {
      const { requestId, ok, error } = message;
      if (!isFiniteNumber(requestId) || typeof ok !== 'boolean') return null;
      return RIDE_STORE_ERRORS.includes(error as RideStoreError)
        ? {
            type: 'rides/result',
            requestId,
            ok,
            error: error as RideStoreError,
          }
        : { type: 'rides/result', requestId, ok };
    }
    case 'import/ready':
      return { type: 'import/ready' };
    case 'import/file': {
      const { requestId } = message;
      if (!isFiniteNumber(requestId)) return null;
      if (message.file === null) {
        return { type: 'import/file', requestId, file: null };
      }
      const file = parseIncomingFile(message.file);
      if (!file) return null;
      return { type: 'import/file', requestId, file };
    }
    case 'import/failed': {
      const { requestId, name, reason } = message;
      if (
        !isFiniteNumber(requestId) ||
        !isImportName(name) ||
        !IMPORT_FAILURES.includes(reason as ImportFailure)
      ) {
        return null;
      }
      return {
        type: 'import/failed',
        requestId,
        name,
        reason: reason as ImportFailure,
      };
    }
    default:
      return null;
  }
}

/**
 * Parse something received from the host. Returns null for anything that is
 * not one of our messages, or one whose payload is malformed — the WebView
 * channel is shared, and a host bug must not become a page crash.
 */
export function decodePageEvent(raw: unknown): PageEvent | null {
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
  return parseEvent(data);
}

/** True when the injected host info describes a protocol we can speak. */
export function isCompatibleHost(info: unknown): info is NativeHostInfo {
  if (!isDict(info) || info.protocolVersion !== PROTOCOL_VERSION) return false;
  const capabilities = info.capabilities;
  return (
    isDict(capabilities) &&
    typeof capabilities.geolocation === 'boolean' &&
    typeof capabilities.keepAwake === 'boolean' &&
    typeof capabilities.heading === 'boolean' &&
    (capabilities.share === undefined ||
      typeof capabilities.share === 'boolean') &&
    (capabilities.backgroundRecording === undefined ||
      typeof capabilities.backgroundRecording === 'boolean') &&
    (capabilities.rides === undefined ||
      typeof capabilities.rides === 'boolean') &&
    (capabilities.haptics === undefined ||
      typeof capabilities.haptics === 'boolean') &&
    (capabilities.fileImport === undefined ||
      typeof capabilities.fileImport === 'boolean')
  );
}
