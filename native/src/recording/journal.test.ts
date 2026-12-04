import { describe, expect, it } from 'vitest';
import type { PositionFix } from '@bikemap/platform/types';
import {
  ABANDONED_AFTER_MS,
  createRideJournal,
  shouldKeepRecording,
} from './journal';
import { memoryJournalStorage } from './memory-storage';

const STARTED_AT = 1_000_000;

function fix(timestamp: number, lng = -85.31): PositionFix {
  return {
    lng,
    lat: 35.05,
    accuracy: 5,
    altitude: 200,
    altitudeAccuracy: null,
    speed: 4,
    heading: null,
    timestamp,
  };
}

function openJournal(maxStoredFixes?: number) {
  const storage = memoryJournalStorage();
  const journal = createRideJournal(storage, { maxStoredFixes });
  journal.open('ride-1', STARTED_AT, 'background');
  return { storage, journal };
}

const seqs = (stored: { seq: number }[]) => stored.map((s) => s.seq);
const times = (stored: { fix: PositionFix }[]) =>
  stored.map((s) => s.fix.timestamp);

describe('createRideJournal', () => {
  it('numbers fixes consecutively in time order, across deliveries', () => {
    const { journal } = openJournal();
    // A deferred iOS batch out of order, then a later one.
    journal.append([fix(STARTED_AT + 3000), fix(STARTED_AT + 1000)]);
    journal.append([fix(STARTED_AT + 4000)]);
    const all = journal.fixesAfter(0);
    expect(seqs(all)).toEqual([1, 2, 3]);
    expect(times(all)).toEqual([
      STARTED_AT + 1000,
      STARTED_AT + 3000,
      STARTED_AT + 4000,
    ]);
    expect(journal.snapshot()?.lastSeq).toBe(3);
  });

  it('drops repeats, late out-of-order fixes and cached fixes from before the start', () => {
    const { journal } = openJournal();
    journal.append([fix(STARTED_AT - 5000)]); // a cached last-known fix
    journal.append([fix(STARTED_AT + 1000), fix(STARTED_AT + 2000)]);
    // The same delivery again, and one older than what is stored.
    const kept = journal.append([
      fix(STARTED_AT + 2000),
      fix(STARTED_AT + 1500),
      fix(STARTED_AT + 3000),
    ]);
    expect(seqs(kept)).toEqual([3]);
    expect(times(journal.fixesAfter(0))).toEqual([
      STARTED_AT + 1000,
      STARTED_AT + 2000,
      STARTED_AT + 3000,
    ]);
  });

  it('drops fixes inside a manual pause by their own timestamps', () => {
    const { journal } = openJournal();
    expect(journal.pause('ride-1', STARTED_AT + 10_000)).toBe(true);
    expect(journal.snapshot()?.status).toBe('paused');
    // Delivered after the pause began, but taken before it: kept.
    journal.append([fix(STARTED_AT + 9000), fix(STARTED_AT + 11_000)]);
    expect(journal.resume('ride-1', STARTED_AT + 20_000)).toBe(true);
    journal.append([fix(STARTED_AT + 19_000), fix(STARTED_AT + 21_000)]);
    expect(times(journal.fixesAfter(0))).toEqual([
      STARTED_AT + 9000,
      STARTED_AT + 21_000,
    ]);
    expect(journal.snapshot()?.pauses).toEqual([
      { startedAt: STARTED_AT + 10_000, endedAt: STARTED_AT + 20_000 },
    ]);
  });

  it('ignores pause and resume for another recording, and repeats', () => {
    const { journal } = openJournal();
    expect(journal.pause('ride-2', STARTED_AT)).toBe(false);
    expect(journal.resume('ride-1', STARTED_AT)).toBe(false);
    expect(journal.pause('ride-1', STARTED_AT + 1)).toBe(true);
    expect(journal.pause('ride-1', STARTED_AT + 2)).toBe(false);
    expect(journal.snapshot()?.pauses).toHaveLength(1);
  });

  it('reads everything back in a new process, and keeps numbering from there', () => {
    const { storage, journal } = openJournal();
    journal.append([fix(STARTED_AT + 1000), fix(STARTED_AT + 2000)]);
    journal.pause('ride-1', STARTED_AT + 2500);

    const reopened = createRideJournal(storage);
    expect(reopened.snapshot()).toMatchObject({
      recordingId: 'ride-1',
      status: 'paused',
      mode: 'background',
      startedAt: STARTED_AT,
      lastSeq: 2,
      ackedSeq: 0,
    });
    expect(times(reopened.fixesAfter(0))).toEqual([
      STARTED_AT + 1000,
      STARTED_AT + 2000,
    ]);
    reopened.resume('ride-1', STARTED_AT + 3000);
    // Still deduplicated against what the old process stored.
    const kept = reopened.append([
      fix(STARTED_AT + 2000),
      fix(STARTED_AT + 4000),
    ]);
    expect(seqs(kept)).toEqual([3]);
  });

  it('skips a torn last line left by a process killed mid-append', () => {
    const { storage, journal } = openJournal();
    journal.append([fix(STARTED_AT + 1000), fix(STARTED_AT + 2000)]);
    storage.files.fixes += '[3,1003000,-85.3';

    const reopened = createRideJournal(storage);
    expect(seqs(reopened.fixesAfter(0))).toEqual([1, 2]);
    // The next fix takes the number the torn one never got.
    expect(seqs(reopened.append([fix(STARTED_AT + 3000)]))).toEqual([3]);
  });

  it('keeps the fix appended after a torn line', () => {
    const { storage, journal } = openJournal();
    journal.append([fix(STARTED_AT + 1000), fix(STARTED_AT + 2000)]);
    storage.files.fixes += '[3,1003000,-85.3';

    const second = createRideJournal(storage);
    expect(seqs(second.append([fix(STARTED_AT + 3000)]))).toEqual([3]);
    const third = createRideJournal(storage);
    expect(seqs(third.fixesAfter(0))).toEqual([1, 2, 3]);
    expect(seqs(third.append([fix(STARTED_AT + 4000)]))).toEqual([4]);
  });

  it('uses no sequence numbers on a failed write', () => {
    const { storage, journal } = openJournal();
    journal.append([fix(STARTED_AT + 1000)]);
    const append = storage.appendFixLines;
    storage.appendFixLines = () => {
      throw new Error('ENOSPC');
    };
    expect(() => journal.append([fix(STARTED_AT + 2000)])).toThrow('ENOSPC');
    storage.appendFixLines = append;
    expect(seqs(journal.append([fix(STARTED_AT + 3000)]))).toEqual([2]);
    expect(seqs(journal.fixesAfter(1))).toEqual([2]);
  });

  it('finds fixes after a hole in the numbering by number', () => {
    const { storage, journal } = openJournal();
    journal.append([1, 2, 3, 4].map((s) => fix(STARTED_AT + s * 1000)));
    // A garbled line in the middle, skipped on load.
    const lines = storage.files.fixes.split('\n').filter(Boolean);
    lines[1] = '[2,garbled';
    storage.files.fixes = `${lines.join('\n')}\n`;
    const reopened = createRideJournal(storage);
    expect(seqs(reopened.fixesAfter(0))).toEqual([1, 3, 4]);
    expect(seqs(reopened.fixesAfter(1))).toEqual([3, 4]);
    expect(seqs(reopened.fixesAfter(3))).toEqual([4]);
    expect(seqs(reopened.fixesAfter(4))).toEqual([]);
  });

  it('ends a recording an earlier process left silent, rather than join fixes from after the gap', () => {
    const { storage, journal } = openJournal();
    journal.append([fix(STARTED_AT + 1000)]);
    journal.acknowledge('ride-1', 1);
    // The process was killed; the OS restored the task at a launch an hour
    // later.
    const later = STARTED_AT + 60 * 60_000;
    const reopened = createRideJournal(storage, { now: () => later });
    expect(reopened.isLive()).toBe(false);
    expect(reopened.append([fix(later)])).toEqual([]);
    expect(reopened.snapshot()?.status).toBe('interrupted');
  });

  it('carries on a recording another process kept feeding', () => {
    const { storage, journal } = openJournal();
    journal.append([fix(STARTED_AT + 1000)]);
    const soon = STARTED_AT + ABANDONED_AFTER_MS - 1000;
    const headless = createRideJournal(storage, { now: () => soon });
    expect(headless.isLive()).toBe(true);
    expect(seqs(headless.append([fix(soon)]))).toEqual([2]);
  });

  it('drops acknowledged fixes, and a new process starts after them', () => {
    const { storage, journal } = openJournal();
    journal.append([1, 2, 3, 4].map((s) => fix(STARTED_AT + s * 1000)));
    journal.acknowledge('ride-1', 2);
    expect(seqs(journal.fixesAfter(0))).toEqual([3, 4]);
    expect(seqs(journal.fixesAfter(3))).toEqual([4]);
    expect(storage.files.fixes.trim().split('\n')).toHaveLength(2);

    const reopened = createRideJournal(storage);
    expect(reopened.snapshot()).toMatchObject({ lastSeq: 4, ackedSeq: 2 });
    expect(seqs(reopened.fixesAfter(0))).toEqual([3, 4]);
  });

  it('keeps numbering past a fully acknowledged log', () => {
    const { storage, journal } = openJournal();
    journal.append([fix(STARTED_AT + 1000), fix(STARTED_AT + 2000)]);
    journal.acknowledge('ride-1', 2);
    expect(storage.files.fixes).toBe('');
    const reopened = createRideJournal(storage);
    expect(seqs(reopened.append([fix(STARTED_AT + 3000)]))).toEqual([3]);
  });

  it('clamps an acknowledgement past the last fix, and ignores old ones', () => {
    const { journal } = openJournal();
    journal.append([fix(STARTED_AT + 1000)]);
    journal.acknowledge('ride-1', 99);
    expect(journal.snapshot()?.ackedSeq).toBe(1);
    journal.acknowledge('ride-1', 0);
    journal.acknowledge('ride-2', 5);
    expect(journal.snapshot()?.ackedSeq).toBe(1);
  });

  it('stops storing at its bound, says so, and tells the task to stop', () => {
    const { journal } = openJournal(3);
    const kept = journal.append(
      [1, 2, 3, 4, 5].map((s) => fix(STARTED_AT + s * 1000)),
    );
    expect(seqs(kept)).toEqual([1, 2, 3]);
    expect(journal.isFull()).toBe(true);
    expect(journal.snapshot()?.isTruncated).toBe(true);
    expect(shouldKeepRecording(journal)).toBe(false);

    // An acknowledgement makes room; the flag stays, because fixes were lost.
    journal.acknowledge('ride-1', 2);
    expect(seqs(journal.append([fix(STARTED_AT + 6000)]))).toEqual([4]);
    expect(journal.snapshot()?.isTruncated).toBe(true);
  });

  it('deletes everything on close, and stores nothing afterwards', () => {
    const { storage, journal } = openJournal();
    journal.append([fix(STARTED_AT + 1000)]);
    journal.close('ride-2'); // someone else's
    expect(journal.snapshot()).not.toBeNull();
    journal.close('ride-1');
    expect(journal.snapshot()).toBeNull();
    expect(storage.files).toEqual({ state: null, fixes: '' });
    expect(journal.append([fix(STARTED_AT + 2000)])).toEqual([]);
    expect(shouldKeepRecording(journal)).toBe(false);
  });

  it('opening a new recording discards the old one', () => {
    const { journal } = openJournal();
    journal.append([fix(STARTED_AT + 1000)]);
    journal.open('ride-2', STARTED_AT + 5000, 'background');
    expect(journal.snapshot()).toMatchObject({
      recordingId: 'ride-2',
      lastSeq: 0,
    });
    expect(seqs(journal.append([fix(STARTED_AT + 6000)]))).toEqual([1]);
  });

  it('treats a missing or garbled state file as no recording, and drops an orphan log', () => {
    const storage = memoryJournalStorage();
    storage.files.fixes = '[1,1001000,-85.3,35,5,null,null,null,null]\n';
    expect(createRideJournal(storage).snapshot()).toBeNull();
    expect(storage.files.fixes).toBe('');

    storage.files.state = '{"recordingId": 7}';
    expect(createRideJournal(storage).snapshot()).toBeNull();
  });

  it('survives storage that cannot be read', () => {
    const storage = memoryJournalStorage();
    storage.readState = () => {
      throw new Error('disk gone');
    };
    const logged: string[] = [];
    const journal = createRideJournal(storage, {
      log: (message) => logged.push(message),
    });
    expect(journal.snapshot()).toBeNull();
    expect(logged).toHaveLength(1);
  });

  it('tells listeners only about fixes that were stored', () => {
    const { journal } = openJournal();
    const heard: number[][] = [];
    const stop = journal.onAppend((stored) => heard.push(seqs([...stored])));
    journal.append([fix(STARTED_AT + 1000)]);
    journal.append([fix(STARTED_AT + 1000)]); // a repeat: nothing to hear
    stop();
    journal.append([fix(STARTED_AT + 2000)]);
    expect(heard).toEqual([[1]]);
  });

  it('stores nothing once interrupted, keeps what it had, and says so across processes', () => {
    const { storage, journal } = openJournal();
    journal.append([fix(STARTED_AT + 1000)]);
    journal.interrupt();
    expect(journal.append([fix(STARTED_AT + 2000)])).toEqual([]);
    expect(journal.pause('ride-1', STARTED_AT + 3000)).toBe(false);
    expect(shouldKeepRecording(journal)).toBe(false);
    const reopened = createRideJournal(storage);
    expect(reopened.snapshot()).toMatchObject({
      status: 'interrupted',
      lastSeq: 1,
    });
    expect(seqs(reopened.fixesAfter(0))).toEqual([1]);
  });

  describe('progress', () => {
    // fix() steps 0.001° of longitude per unit: about 91 m at 35° N.
    const STEP_METERS = 91.1;

    it('counts acknowledged fixes too, across a new process', () => {
      const { storage, journal } = openJournal();
      journal.append(
        [1, 2, 3].map((s) => fix(STARTED_AT + s * 1000, -85.31 + s * 0.001)),
      );
      journal.acknowledge('ride-1', 3);
      journal.append([fix(STARTED_AT + 4000, -85.31 + 0.004)]);
      const now = STARTED_AT + 10_000;
      expect(journal.progress(now)?.distanceMeters).toBeCloseTo(
        3 * STEP_METERS,
        -1,
      );

      // Fixes 1–3 are gone from the log; 4 is still there and the stored
      // totals were written before it arrived.
      const reopened = createRideJournal(storage);
      expect(reopened.fixesAfter(0)).toHaveLength(1);
      expect(reopened.progress(now)).toEqual(journal.progress(now));
    });

    it('stops the clock while paused', () => {
      const { journal } = openJournal();
      journal.pause('ride-1', STARTED_AT + 10_000);
      expect(journal.progress(STARTED_AT + 50_000)).toMatchObject({
        status: 'paused',
        elapsedMs: 10_000,
      });
    });

    it('is null with nothing open, or once interrupted', () => {
      const storage = memoryJournalStorage();
      const journal = createRideJournal(storage);
      expect(journal.progress(STARTED_AT)).toBeNull();
      journal.open('ride-1', STARTED_AT, 'background');
      journal.interrupt();
      expect(journal.progress(STARTED_AT)).toBeNull();
    });

    it('counts again from the stored fixes when the state has no totals', () => {
      const { storage, journal } = openJournal();
      journal.append(
        [1, 2].map((s) => fix(STARTED_AT + s * 1000, -85.31 + s * 0.001)),
      );
      const state = JSON.parse(storage.files.state ?? '{}');
      delete state.totals;
      storage.files.state = JSON.stringify(state);
      const reopened = createRideJournal(storage);
      expect(reopened.snapshot()?.lastSeq).toBe(2);
      expect(reopened.progress(STARTED_AT + 5000)?.distanceMeters).toBeCloseTo(
        STEP_METERS,
        -1,
      );
    });
  });
});
