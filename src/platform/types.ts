/**
 * Device capabilities the map depends on, behind interfaces.
 *
 * In a browser these wrap the Web APIs (navigator.geolocation, the Screen Wake
 * Lock API, DeviceOrientationEvent). Inside the Expo shell the same interfaces
 * are fulfilled by the native side — background location, expo-keep-awake,
 * the device compass — without the map code knowing which it has. Nothing
 * outside src/platform may touch those Web APIs directly.
 */

export type Unsubscribe = () => void;

/** A GPS fix in the app's own shape: no DOM GeolocationPosition leaks past
 *  the platform layer. Units are metres, metres per second and degrees. */
export interface PositionFix {
  lng: number;
  lat: number;
  /** Horizontal accuracy radius. */
  accuracy: number;
  altitude: number | null;
  altitudeAccuracy: number | null;
  speed: number | null;
  /** Course over ground, 0–360 clockwise from north. */
  heading: number | null;
  /** Unix ms. */
  timestamp: number;
}

export type PositionErrorCode = 'permission-denied' | 'unavailable' | 'timeout';

export interface PositionError {
  code: PositionErrorCode;
  message: string;
}

export interface PositionOptions {
  /** Prefer the GPS radio over network positioning. */
  highAccuracy?: boolean;
  /** Accept a cached fix no older than this. */
  maximumAgeMs?: number;
  /** Give up on a single fix after this long. */
  timeoutMs?: number;
}

export interface GeolocationService {
  isSupported(): boolean;
  watchPosition(
    onFix: (fix: PositionFix) => void,
    onError: (error: PositionError) => void,
    options?: PositionOptions,
  ): Unsubscribe;
  /** Rejects with a PositionError. */
  getCurrentPosition(options?: PositionOptions): Promise<PositionFix>;
}

/**
 * One position stream shared by everything that wants fixes. The first
 * subscriber starts the underlying watch, the last one stops it, so the
 * location marker and the ride recorder never run two GPS watches at once.
 */
export interface PositionWatch {
  /**
   * `onError` receives every error plus whether it ended the stream (see
   * `isFatalPositionError`). The stream decides once, so subscribers that
   * joined at different times can't disagree about whether GPS is gone.
   * After a fatal error the stream has stopped the hardware; the next
   * subscriber starts it again.
   */
  subscribe(
    onFix: (fix: PositionFix) => void,
    onError?: (error: PositionError, isFatal: boolean) => void,
  ): Unsubscribe;
  /**
   * Ask for a single fix outside the stream — a cached coarse one to paint
   * the dot on a cold start, or a nudge to the hardware after the app comes
   * back from the background. It is returned, not broadcast: a cached fix
   * must never become a ride track point.
   */
  requestFix(options?: PositionOptions): Promise<PositionFix>;
}

export interface KeepAwakeService {
  isSupported(): boolean;
  /**
   * Keep the screen on until the returned function is called. Holders are
   * counted, so tracking and recording can each hold it and the screen is
   * released only when the last one lets go.
   */
  acquire(): Unsubscribe;
}

export interface HeadingService {
  isSupported(): boolean;
  /**
   * Some platforms (iOS Safari) gate the compass behind a prompt that must be
   * triggered from a user gesture. Resolves true when readings may follow.
   */
  requestPermission(): Promise<boolean>;
  /** Raw magnetic heading in degrees, 0–360 clockwise from north. */
  watchHeading(onHeading: (headingDegrees: number) => void): Unsubscribe;
}

export interface ExportFile {
  filename: string;
  mimeType: string;
  content: string;
}

/** What happened to a share: the caller words its toast from this. */
export type ShareOutcome = 'downloaded' | 'copied' | 'shared' | 'failed';

export interface ShareService {
  isSupported(): boolean;
  /** Hand a generated file (a GPX) to the rider: a download in a browser,
   *  the share sheet in the shell. */
  exportFile(file: ExportFile): Promise<ShareOutcome>;
  /** Share a link to what is on screen: the clipboard in a browser, the
   *  share sheet in the shell. */
  shareLink(url: string): Promise<ShareOutcome>;
}

/** Why the page wants a haptic; the platform decides how it feels. */
export type HapticEffect = 'selection' | 'success' | 'warning';

export interface HapticsService {
  /** Fire and forget. Does nothing where there are no haptics (a browser). */
  play(effect: HapticEffect): void;
}

/** `background`: the host records with the screen off and replays the
 *  fixes. `foreground`: the page records from its own position watch, as in
 *  a browser, and nothing is recorded while it cannot run. */
export type RecordingMode = 'background' | 'foreground';

/** `interrupted`: the app was killed and the host is no longer recording.
 *  Without background permission nothing restarts it; its stored fixes wait
 *  for the page to collect them into crash recovery. */
export type RecordingStatus = 'recording' | 'paused' | 'interrupted';

/** A manual pause, Unix ms. `endedAt` is null while it lasts. */
export interface RecordingPause {
  startedAt: number;
  endedAt: number | null;
}

/** The host's view of a recording: the authority for its status, pause
 *  boundaries and stored fixes while it runs in the background. */
export interface RecordingSnapshot {
  recordingId: string;
  status: RecordingStatus;
  mode: RecordingMode;
  /** Unix ms, as the page sent it. */
  startedAt: number;
  /** Sequence number of the newest stored fix; 0 before the first. */
  lastSeq: number;
  /** The page has saved every fix through this one. */
  ackedSeq: number;
  pauses: RecordingPause[];
  /** Storage reached its bound and newer fixes were not kept. */
  isTruncated: boolean;
}

/** Stored fixes, in order: `fixes[i]` has sequence number `firstSeq + i`.
 *  A null is a fix that failed validation; its number is still used. */
export interface RecordedFixBatch {
  recordingId: string;
  firstSeq: number;
  /** The host holds no fix numbered after this and before `firstSeq`, so a
   *  number skipped up to here is a hole in its journal, not a lost
   *  delivery. Absent: `firstSeq - 1`, and any skipped number was lost. */
  afterSeq?: number;
  fixes: ReadonlyArray<PositionFix | null>;
}

/**
 * Ride recording that survives the page not running. Only the native shell
 * implements it; in a browser `isBackgroundCapable()` is false, `start`
 * resolves `foreground` and the recorder reads its own position watch.
 */
export interface RecordingService {
  isBackgroundCapable(): boolean;
  /** Ask the host to record. Resolves with the mode the host could give (it
   *  asks for background location permission first); the page records from
   *  its own watch until then. */
  start(recordingId: string, startedAt: number): Promise<RecordingMode>;
  pause(recordingId: string, at: number): void;
  resume(recordingId: string, at: number): void;
  /** End the recording and discard what the host stored. Send only once the
   *  page holds every fix it needs. */
  stop(recordingId: string): void;
  /** Every fix through `throughSeq` is saved on the page's side. */
  acknowledge(recordingId: string, throughSeq: number): void;
  /** The recording the host has open, if any. */
  sync(): Promise<RecordingSnapshot | null>;
  /**
   * Have the host send every stored fix after `afterSeq` through `onFixes`.
   * Resolves once they have all been sent, with the last sequence number
   * sent, or null when the host answered that it no longer has the
   * recording. Rejects when the host went quiet (no batch and no answer for
   * a while; a slow, long replay is not cut off) or could not be asked: its
   * copy may still hold fixes the page lacks.
   */
  replay(recordingId: string, afterSeq: number): Promise<number | null>;
  onFixes(handler: (batch: RecordedFixBatch) => void): Unsubscribe;
}

// ---------------------------------------------------------------------------
// Saved rides. The shapes live here, not in src/data, because the native host
// stores them and may import nothing from the web app but src/platform.

/** A track point as saved: accuracy and speed are dropped once the ride's
 *  stats are computed. */
export interface StoredRidePoint {
  lng: number;
  lat: number;
  altitude: number | null;
  /** Unix ms. */
  timestamp: number;
  /** The point follows a pause or recovery gap. */
  segmentStart?: boolean;
}

export interface RideStats {
  distance: number; // meters
  elapsedTime: number; // ms
  movingTime: number; // ms (excluding stops)
  avgSpeed: number; // m/s (distance / movingTime)
  maxSpeed: number; // m/s
  elevationGain: number; // meters
  elevationLoss: number; // meters
  elevationMin: number; // meters
  elevationMax: number; // meters
}

export interface RecordedRide {
  id: string;
  name: string;
  startTime: number; // Unix ms
  endTime: number; // Unix ms
  points: StoredRidePoint[];
  stats: RideStats;
  bounds: [number, number, number, number]; // [swLng, swLat, neLng, neLat]
}

export interface RideSummary {
  id: string;
  name: string;
  startTime: number;
  stats: RideStats;
}

export interface RideStorageUsage {
  usedKB: number;
  totalKB: number;
}

/**
 * Where saved rides live. In a browser that is IndexedDB. Inside an app that
 * claims the `rides` capability it is the app's own storage, with IndexedDB
 * kept as a mirror: a fallback when the host does not answer, and the
 * source of the one-time copy of rides saved before the app could hold them.
 */
export interface RideStoreService {
  /** Newest first. */
  list(): Promise<RideSummary[]>;
  load(id: string): Promise<RecordedRide | null>;
  /** Rejects only when the ride could be kept nowhere. */
  save(ride: RecordedRide): Promise<void>;
  /** Rejects when the rename did not reach the store of record. A ride that
   *  does not exist is not an error. */
  rename(id: string, name: string): Promise<void>;
  /** Rejects when the delete did not reach the store of record. */
  delete(id: string): Promise<void>;
  /** Space used against the quota, or null when there is no quota to show. */
  usage(): Promise<RideStorageUsage | null>;
}

// ---------------------------------------------------------------------------
// Files handed to the app: a GPX opened with it, or shared to it.

/** A file the rider handed the app. `bytes` are untrusted: the caller
 *  parses and validates them. The name is display only. */
export type ImportedFile =
  | { status: 'ok'; name: string; bytes: Uint8Array }
  /** Past the size bound, so the app never read it. */
  | { status: 'too-large'; name: string }
  /** The app could not open it. */
  | { status: 'unreadable'; name: string };

export interface FileImportService {
  /** Files the rider opens with the app or shares to it, each delivered
   *  once. A browser has none: nothing ever arrives. */
  onFile(handler: (file: ImportedFile) => void): Unsubscribe;
}

export interface PlatformServices {
  /** Which side fulfils the services. UI may differ (e.g. no install prompt
   *  inside the native shell). */
  kind: 'web' | 'native';
  geolocation: GeolocationService;
  positions: PositionWatch;
  keepAwake: KeepAwakeService;
  heading: HeadingService;
  share: ShareService;
  haptics: HapticsService;
  recording: RecordingService;
  rides: RideStoreService;
  fileImport: FileImportService;
}
