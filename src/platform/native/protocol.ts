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
  PositionError,
  PositionErrorCode,
  PositionFix,
  PositionOptions,
  RecordingMode,
  RecordingPause,
  RecordingSnapshot,
  RecordingStatus,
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
}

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
    };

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
   */
  | {
      type: 'recording/fixes';
      recordingId: string;
      firstSeq: number;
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
    };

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
      const { recordingId, firstSeq } = message;
      if (
        !isRecordingId(recordingId) ||
        !isSeq(firstSeq) ||
        firstSeq < 1 ||
        !Array.isArray(message.fixes)
      ) {
        return null;
      }
      return {
        type: 'recording/fixes',
        recordingId,
        firstSeq,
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
      typeof capabilities.backgroundRecording === 'boolean')
  );
}
