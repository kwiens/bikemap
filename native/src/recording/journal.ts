// The one authority for a ride recorded in the background: its status, its
// pause boundaries and every fix stored for it, numbered in order.
//
// The background location task appends to it from whatever JavaScript
// context the OS woke (the app's own, or a headless one after the process
// was killed), so it is synchronous and durable: a fix is on disk before
// `append` returns, and a new process reads back exactly what the old one
// stored. Pure logic over a `JournalStorage`; the file-backed storage is
// `src/adapters/journal-files.ts`.

import type {
  PositionFix,
  RecordingMode,
  RecordingPause,
  RecordingSnapshot,
  RecordingStatus,
} from '@bikemap/platform/types';
import {
  addFix,
  EMPTY_TOTALS,
  rideProgress,
  type RideProgress,
  type RideTotals,
} from '@bikemap/platform/ride-totals';
import { parseRideTotals } from './totals-file';

export interface StoredFix {
  seq: number;
  fix: PositionFix;
}

/** What is written to the state file. Fixes live in their own log. */
interface JournalState {
  recordingId: string;
  status: RecordingStatus;
  mode: RecordingMode;
  startedAt: number;
  ackedSeq: number;
  pauses: RecordingPause[];
  isTruncated: boolean;
  /** Time and distance through `totals.throughSeq`, for the lock screen.
   *  Written whenever the state is, never on its own: on load the fixes
   *  after it are folded in again, so it need not keep up with the log. */
  totals: RideTotals;
  /** The JavaScript runtime that opened it; see `isLive`. */
  sessionId?: string;
  /** Timestamp of the newest acknowledged fix: what the log no longer
   *  holds once the page has acknowledged everything. */
  lastFixAt?: number;
}

/**
 * One recording's files. Implementations must make `writeState` and
 * `replaceFixLines` atomic (write elsewhere, then move into place): a
 * process killed half way must leave the old contents, not a torn file.
 * `appendFixLines` may leave a torn last line; reading skips it.
 */
export interface JournalStorage {
  readState(): string | null;
  /** Null deletes the state. */
  writeState(json: string | null): void;
  readFixLines(): string[];
  appendFixLines(lines: string[]): void;
  replaceFixLines(lines: string[]): void;
}

type Unsubscribe = () => void;

export interface RideJournal {
  snapshot(): RecordingSnapshot | null;
  /**
   * Whether the open recording is still being fed. One this JavaScript
   * runtime opened is. One an earlier runtime opened is only if its fixes
   * kept arriving (a headless delivery carried it on) or it is paused:
   * otherwise its process was killed, and a location task the OS restores
   * at the next launch would deliver fixes from after the gap, joining two
   * rides.
   */
  isLive(): boolean;
  /** Start a new recording, discarding anything stored for an older one. */
  open(recordingId: string, startedAt: number, mode: RecordingMode): void;
  /** The task is gone (the app was killed): store nothing more, keep what
   *  was stored for the page to collect. */
  interrupt(): void;
  /** False when `recordingId` is not the open recording, or it is already
   *  in that state. */
  pause(recordingId: string, at: number): boolean;
  resume(recordingId: string, at: number): boolean;
  /**
   * Store new fixes for the open recording. Returns the ones kept, with
   * their sequence numbers. Dropped: anything with no recording open, from
   * before the recording started, inside a manual pause, not newer than the
   * last stored fix (repeats and out-of-order deliveries), or past the
   * storage bound.
   */
  append(fixes: readonly PositionFix[]): StoredFix[];
  /** Stored fixes with a sequence number above `seq`, in order. Fixes the
   *  page acknowledged are gone. */
  fixesAfter(seq: number): StoredFix[];
  /** The page saved every fix through `throughSeq`: drop them. */
  acknowledge(recordingId: string, throughSeq: number): void;
  /** No more room: newer fixes are being dropped. */
  isFull(): boolean;
  /** End the recording and delete everything stored for it. With an id,
   *  only if that is the open recording. */
  close(recordingId?: string): void;
  onAppend(listener: (stored: readonly StoredFix[]) => void): Unsubscribe;
  /** Riding time and distance at `now`, counted from every fix stored since
   *  the start (acknowledged ones included). Null unless recording or
   *  paused. */
  progress(now: number): RideProgress | null;
}

/**
 * Unacknowledged fixes kept at most: about 27 hours at one fix a second,
 * some 10 MB of log. The page acknowledges every ten seconds while it runs,
 * so only a recording nobody has opened for a day gets here, and then the
 * task stops (`shouldKeepRecording`) instead of filling the disk.
 */
export const MAX_STORED_FIXES = 100_000;

/**
 * A recording an earlier runtime opened that has stored nothing for this
 * long is taken to have ended when that process was killed. Fixes arrive
 * about once a second while one runs; minutes of silence outside a pause
 * means nothing was delivering them.
 */
export const ABANDONED_AFTER_MS = 5 * 60_000;

interface RideJournalOptions {
  maxStoredFixes?: number;
  /** Identifies this JavaScript runtime; random unless a test sets it. */
  sessionId?: string;
  now?: () => number;
  log?: (message: string, detail?: unknown) => void;
}

export function createRideJournal(
  storage: JournalStorage,
  options: RideJournalOptions = {},
): RideJournal {
  const maxStoredFixes = options.maxStoredFixes ?? MAX_STORED_FIXES;
  const sessionId = options.sessionId ?? randomSessionId();
  const now = options.now ?? Date.now;
  const log = options.log ?? (() => {});
  const listeners = new Set<(stored: readonly StoredFix[]) => void>();

  let state: JournalState | null = null;
  let unacked: StoredFix[] = [];
  let lastSeq = 0;
  let lastTimestamp = -Infinity;

  load();

  function load(): void {
    state = parseState(safely(() => storage.readState(), null));
    if (!state) {
      // A log with no state belongs to nothing (a close that was killed
      // between its two writes); its fixes cannot be attributed.
      safely(() => storage.replaceFixLines([]), undefined);
      return;
    }
    lastSeq = state.ackedSeq;
    for (const line of safely(() => storage.readFixLines(), [])) {
      const stored = decodeLine(line);
      // Torn or garbled lines are skipped; so is anything out of order,
      // which only a bug could have written.
      if (!stored || stored.seq <= lastSeq) continue;
      lastSeq = stored.seq;
      lastTimestamp = Math.max(lastTimestamp, stored.fix.timestamp);
      unacked.push(stored);
    }
    // Fixes stored since the totals were last written (`addFix` skips the
    // ones already in them).
    fold(unacked);
  }

  function fold(stored: readonly StoredFix[]): void {
    if (!state) return;
    for (const { seq, fix } of stored) {
      state.totals = addFix(state.totals, seq, fix, state.pauses);
    }
  }

  function safely<T>(work: () => T, fallback: T): T {
    try {
      return work();
    } catch (error) {
      log('Recording storage could not be read', error);
      return fallback;
    }
  }

  function saveState(): void {
    storage.writeState(state ? JSON.stringify(state) : null);
  }

  function isInPause(timestamp: number): boolean {
    return (state?.pauses ?? []).some(
      (pause) =>
        timestamp >= pause.startedAt &&
        (pause.endedAt === null || timestamp < pause.endedAt),
    );
  }

  /** When the recording last showed signs of life, Unix ms. */
  function lastActivityAt(current: JournalState): number {
    let at = Math.max(current.startedAt, current.lastFixAt ?? -Infinity);
    at = Math.max(at, lastTimestamp);
    for (const pause of current.pauses) {
      at = Math.max(at, pause.startedAt, pause.endedAt ?? -Infinity);
    }
    return at;
  }

  /** Opened by an earlier runtime and silent for longer than a live
   *  recording ever is, as of `at`. */
  function isAbandoned(current: JournalState, at: number): boolean {
    return (
      current.sessionId !== sessionId &&
      current.status === 'recording' &&
      at - lastActivityAt(current) > ABANDONED_AFTER_MS
    );
  }

  function reset(): void {
    unacked = [];
    lastSeq = 0;
    lastTimestamp = -Infinity;
  }

  return {
    snapshot() {
      if (!state) return null;
      return {
        recordingId: state.recordingId,
        status: state.status,
        mode: state.mode,
        startedAt: state.startedAt,
        lastSeq,
        ackedSeq: state.ackedSeq,
        pauses: state.pauses.map((pause) => ({ ...pause })),
        isTruncated: state.isTruncated,
      };
    },

    isLive() {
      return (
        state !== null &&
        state.status !== 'interrupted' &&
        !isAbandoned(state, now())
      );
    },

    open(recordingId, startedAt, mode) {
      // The log first: a state file must never describe someone else's fixes.
      storage.replaceFixLines([]);
      state = {
        recordingId,
        status: 'recording',
        mode,
        startedAt,
        ackedSeq: 0,
        pauses: [],
        isTruncated: false,
        totals: EMPTY_TOTALS,
        sessionId,
      };
      reset();
      saveState();
    },

    interrupt() {
      if (!state || state.status === 'interrupted') return;
      state.status = 'interrupted';
      saveState();
    },

    pause(recordingId, at) {
      if (state?.recordingId !== recordingId || state.status !== 'recording') {
        return false;
      }
      state.status = 'paused';
      state.pauses.push({ startedAt: at, endedAt: null });
      saveState();
      return true;
    },

    resume(recordingId, at) {
      if (state?.recordingId !== recordingId || state.status !== 'paused') {
        return false;
      }
      const pause = state.pauses[state.pauses.length - 1];
      if (pause) pause.endedAt = Math.max(at, pause.startedAt);
      state.status = 'recording';
      saveState();
      return true;
    },

    append(fixes) {
      if (!state || state.status === 'interrupted') return [];
      const newest = Math.max(...fixes.map((fix) => fix.timestamp));
      if (fixes.length > 0 && isAbandoned(state, newest)) {
        // A task the OS restored after the process that started it was
        // killed: the ride ended there, and these are from after the gap.
        state.status = 'interrupted';
        saveState();
        return [];
      }
      const stored: StoredFix[] = [];
      // Numbered in locals and committed only once the write succeeds: a
      // failed write must not use up sequence numbers, or the page would
      // number a later batch wrongly and replays would skip fixes.
      let nextSeq = lastSeq;
      let nextTimestamp = lastTimestamp;
      // iOS can hand over a deferred batch; order it before numbering.
      const ordered = [...fixes].sort((a, b) => a.timestamp - b.timestamp);
      for (const fix of ordered) {
        if (fix.timestamp < state.startedAt) continue;
        if (fix.timestamp <= nextTimestamp) continue;
        if (isInPause(fix.timestamp)) continue;
        if (unacked.length + stored.length >= maxStoredFixes) {
          if (!state.isTruncated) {
            state.isTruncated = true;
            saveState();
          }
          break;
        }
        nextSeq += 1;
        nextTimestamp = fix.timestamp;
        stored.push({ seq: nextSeq, fix });
      }
      if (stored.length === 0) return stored;
      // On disk before anyone hears about them.
      storage.appendFixLines(stored.map(encodeLine));
      lastSeq = nextSeq;
      lastTimestamp = nextTimestamp;
      unacked.push(...stored);
      fold(stored);
      for (const listener of [...listeners]) listener(stored);
      return stored;
    },

    fixesAfter(seq) {
      // Searched by number, not taken as an offset: a garbled line skipped
      // on load leaves a hole in the numbering. Bounded by log2 of the
      // unacknowledged fixes.
      let low = 0;
      let high = unacked.length;
      while (low < high) {
        const middle = (low + high) >>> 1;
        if (unacked[middle].seq <= seq) low = middle + 1;
        else high = middle;
      }
      return unacked.slice(low);
    },

    acknowledge(recordingId, throughSeq) {
      if (state?.recordingId !== recordingId) return;
      const through = Math.min(throughSeq, lastSeq);
      if (through <= state.ackedSeq) return;
      state.ackedSeq = through;
      const newestAcked = unacked
        .filter((stored) => stored.seq <= through)
        .pop();
      if (newestAcked) state.lastFixAt = newestAcked.fix.timestamp;
      // The state first: a log compacted under an older ackedSeq still
      // reads back correctly, and the reverse only keeps extra lines.
      saveState();
      unacked = unacked.filter((stored) => stored.seq > through);
      storage.replaceFixLines(unacked.map(encodeLine));
    },

    isFull() {
      return unacked.length >= maxStoredFixes;
    },

    close(recordingId) {
      if (!state) return;
      if (recordingId !== undefined && state.recordingId !== recordingId) {
        return;
      }
      state = null;
      reset();
      saveState();
      storage.replaceFixLines([]);
    },

    onAppend(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    progress(now) {
      if (!state || state.status === 'interrupted') return null;
      return rideProgress(
        state.totals,
        {
          status: state.status,
          startedAt: state.startedAt,
          pauses: state.pauses,
        },
        now,
      );
    },
  };
}

/**
 * Whether the background task should keep running after delivering fixes.
 * It must not when nothing is open (a recording stopped while the task was
 * still registered, or one lost with its files) or when storage is full:
 * with no page collecting the fixes, more GPS only drains the battery.
 */
export function shouldKeepRecording(journal: RideJournal): boolean {
  const status = journal.snapshot()?.status;
  return status !== undefined && status !== 'interrupted' && !journal.isFull();
}

// ---------------------------------------------------------------------------
// Encoding. One fix per line as a compact array, so a day's log stays around
// ten megabytes and an append is one short write.

function encodeLine({ seq, fix }: StoredFix): string {
  return JSON.stringify([
    seq,
    fix.timestamp,
    fix.lng,
    fix.lat,
    fix.accuracy,
    fix.altitude,
    fix.altitudeAccuracy,
    fix.speed,
    fix.heading,
  ]);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isNullableNumber(value: unknown): value is number | null {
  return value === null || isFiniteNumber(value);
}

function decodeLine(line: string): StoredFix | null {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return null;
  }
  if (!Array.isArray(value) || value.length !== 9) return null;
  const [seq, timestamp, lng, lat, accuracy, altitude, altAcc, speed, heading] =
    value as unknown[];
  if (
    !isFiniteNumber(seq) ||
    !Number.isSafeInteger(seq) ||
    seq < 1 ||
    !isFiniteNumber(timestamp) ||
    !isFiniteNumber(lng) ||
    !isFiniteNumber(lat) ||
    !isFiniteNumber(accuracy) ||
    !isNullableNumber(altitude) ||
    !isNullableNumber(altAcc) ||
    !isNullableNumber(speed) ||
    !isNullableNumber(heading)
  ) {
    return null;
  }
  return {
    seq,
    fix: {
      lng,
      lat,
      accuracy,
      altitude,
      altitudeAccuracy: altAcc,
      speed,
      heading,
      timestamp,
    },
  };
}

const STATUSES: readonly RecordingStatus[] = [
  'recording',
  'paused',
  'interrupted',
];
const MODES: readonly RecordingMode[] = ['background', 'foreground'];

function parseState(json: string | null): JournalState | null {
  if (!json) return null;
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Record<string, unknown>;
  if (
    typeof v.recordingId !== 'string' ||
    !STATUSES.includes(v.status as RecordingStatus) ||
    !MODES.includes(v.mode as RecordingMode) ||
    !isFiniteNumber(v.startedAt) ||
    !isFiniteNumber(v.ackedSeq) ||
    typeof v.isTruncated !== 'boolean' ||
    !Array.isArray(v.pauses)
  ) {
    return null;
  }
  const pauses: RecordingPause[] = [];
  for (const raw of v.pauses as unknown[]) {
    if (typeof raw !== 'object' || raw === null) return null;
    const { startedAt, endedAt } = raw as Record<string, unknown>;
    if (!isFiniteNumber(startedAt) || !isNullableNumber(endedAt)) return null;
    pauses.push({ startedAt, endedAt });
  }
  return {
    recordingId: v.recordingId,
    status: v.status as RecordingStatus,
    mode: v.mode as RecordingMode,
    startedAt: v.startedAt,
    ackedSeq: v.ackedSeq,
    pauses,
    isTruncated: v.isTruncated,
    // Missing (a journal from before totals) or unreadable: count again
    // from the fixes still stored. Acknowledged ones are gone, so the
    // distance restarts low; the ride itself is unaffected.
    totals: parseRideTotals(v.totals) ?? EMPTY_TOTALS,
    ...(typeof v.sessionId === 'string' && { sessionId: v.sessionId }),
    ...(isFiniteNumber(v.lastFixAt) && { lastFixAt: v.lastFixAt }),
  };
}

function randomSessionId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}
