import { describe, expect, it, vi } from 'vitest';
import {
  decodePageEvent,
  type PageEvent,
} from '@bikemap/platform/native/protocol';
import type { PositionFix } from '@bikemap/platform/types';
import {
  createRecordingController,
  type BackgroundLocationAdapter,
  type RecordingCommand,
} from './controller';
import {
  ABANDONED_AFTER_MS,
  createRideJournal,
  type RideJournal,
} from './journal';
import { memoryJournalStorage } from './memory-storage';

const STARTED_AT = 1_000_000;

function fix(timestamp: number): PositionFix {
  return {
    lng: -121.3,
    lat: 44.05,
    accuracy: 5,
    altitude: 1100,
    altitudeAccuracy: 3,
    speed: 4,
    heading: 90,
    timestamp,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

interface Options {
  journal?: RideJournal;
  /** Whether "while using" is granted. */
  permission?: boolean | Promise<boolean>;
  isStarted?: boolean;
  maxBatchSize?: number;
}

/** What the lock screen was told, in order. */
function fakeLockScreen() {
  const calls: string[] = [];
  return {
    calls,
    refresh: () => {
      calls.push('refresh');
    },
    clear: () => {
      calls.push('clear');
    },
  };
}

function harness(options: Options = {}) {
  const storage = memoryJournalStorage();
  const journal = options.journal ?? createRideJournal(storage);
  let isStarted = options.isStarted ?? false;
  const location = {
    requestPermission: vi.fn(async () => options.permission ?? true),
    start: vi.fn(async () => {
      isStarted = true;
    }),
    stop: vi.fn(async () => {
      isStarted = false;
    }),
    isStarted: vi.fn(async () => isStarted),
  } satisfies BackgroundLocationAdapter;
  const events: PageEvent[] = [];
  const log = vi.fn();
  const lockScreen = fakeLockScreen();
  const controller = createRecordingController({
    journal,
    location,
    // Through the page's own decoder, as the WebView delivers it.
    send: (event) => {
      const decoded = decodePageEvent(
        JSON.stringify({ source: 'bikemap', v: 1, ...event }),
      );
      if (!decoded) throw new Error(`Page would drop ${event.type}`);
      events.push(decoded);
    },
    log,
    maxBatchSize: options.maxBatchSize,
    lockScreen,
    now: () => STARTED_AT,
  });
  const handle = (command: RecordingCommand) => controller.handle(command);
  const start = (recordingId = 'ride-1', requestId = 1) =>
    handle({
      type: 'recording/start',
      requestId,
      recordingId,
      startedAt: STARTED_AT,
    });
  const ofType = <T extends PageEvent['type']>(type: T) =>
    events.filter((e): e is Extract<PageEvent, { type: T }> => e.type === type);
  /** Every fix the page received, by sequence number. */
  const receivedSeqs = () =>
    ofType('recording/fixes').flatMap((batch) =>
      batch.fixes.map((_, i) => batch.firstSeq + i),
    );
  return {
    journal,
    storage,
    location,
    lockScreen,
    events,
    log,
    controller,
    handle,
    start,
    ofType,
    receivedSeqs,
  };
}

describe('recording/start', () => {
  it('asks for permission, opens the journal, starts the task and answers background', async () => {
    const h = harness();
    h.start();
    await h.controller.idle();
    expect(h.location.requestPermission).toHaveBeenCalledTimes(1);
    expect(h.location.start).toHaveBeenCalledTimes(1);
    expect(h.journal.snapshot()).toMatchObject({
      recordingId: 'ride-1',
      mode: 'background',
      startedAt: STARTED_AT,
    });
    expect(h.ofType('recording/state')).toEqual([
      expect.objectContaining({
        requestId: 1,
        recording: expect.objectContaining({
          recordingId: 'ride-1',
          mode: 'background',
        }),
      }),
    ]);
  });

  it('starts nothing when "while using" is refused, and says so', async () => {
    const h = harness({ permission: false });
    h.start();
    await h.controller.idle();
    expect(h.location.start).not.toHaveBeenCalled();
    expect(h.journal.snapshot()).toBeNull();
    expect(h.ofType('recording/state')[0].recording).toMatchObject({
      recordingId: 'ride-1',
      mode: 'foreground',
    });
  });

  it('falls back to the foreground and keeps nothing when the task will not start', async () => {
    const h = harness();
    h.location.start.mockRejectedValueOnce(new Error('no background mode'));
    h.start();
    await h.controller.idle();
    expect(h.journal.snapshot()).toBeNull();
    expect(h.ofType('recording/state')[0].recording?.mode).toBe('foreground');
  });

  it('answers a repeated start for the open recording without asking again', async () => {
    const h = harness();
    h.start();
    await h.controller.idle();
    h.start('ride-1', 2);
    await h.controller.idle();
    expect(h.location.requestPermission).toHaveBeenCalledTimes(1);
    expect(h.ofType('recording/state').map((e) => e.requestId)).toEqual([1, 2]);
  });

  it('replaces a recording the page lost track of', async () => {
    const h = harness();
    h.start('old');
    await h.controller.idle();
    h.start('new', 2);
    await h.controller.idle();
    expect(h.journal.snapshot()?.recordingId).toBe('new');
    expect(h.location.stop).toHaveBeenCalledTimes(1);
    expect(h.location.start).toHaveBeenCalledTimes(2);
  });
});

describe('stop while starting', () => {
  it('during the permission prompt: never starts the task, answers null', async () => {
    const prompt = deferred<boolean>();
    const h = harness({ permission: prompt.promise });
    h.start();
    await tick();
    h.handle({ type: 'recording/stop', recordingId: 'ride-1' });
    prompt.resolve(true);
    await h.controller.idle();
    expect(h.location.start).not.toHaveBeenCalled();
    expect(h.journal.snapshot()).toBeNull();
    expect(h.ofType('recording/state')[0].recording).toBeNull();
  });

  it('while the task is starting: stops it and deletes what was stored', async () => {
    const h = harness();
    const starting = deferred<void>();
    h.location.start.mockImplementationOnce(() => starting.promise);
    h.start();
    await tick();
    expect(h.journal.snapshot()).not.toBeNull();
    h.journal.append([fix(STARTED_AT + 1000)]);
    h.handle({ type: 'recording/stop', recordingId: 'ride-1' });
    expect(h.journal.snapshot()).toBeNull();
    starting.resolve();
    await h.controller.idle();
    expect(h.location.stop).toHaveBeenCalled();
    expect(await h.location.isStarted()).toBe(false);
    expect(h.storage.files).toEqual({ state: null, fixes: '' });
  });

  it('a page that goes away mid-prompt cancels its start', async () => {
    const prompt = deferred<boolean>();
    const h = harness({ permission: prompt.promise });
    h.start();
    await tick();
    h.controller.pageReloaded();
    prompt.resolve(true);
    await h.controller.idle();
    expect(h.location.start).not.toHaveBeenCalled();
    expect(h.journal.snapshot()).toBeNull();
    // Nobody to answer: the old page is gone.
    expect(h.events).toEqual([]);
  });
});

describe('recording/stop', () => {
  it('stops the task and deletes the journal', async () => {
    const h = harness();
    h.start();
    await h.controller.idle();
    h.journal.append([fix(STARTED_AT + 1000)]);
    h.handle({ type: 'recording/stop', recordingId: 'ride-1' });
    await h.controller.idle();
    expect(h.location.stop).toHaveBeenCalledTimes(1);
    expect(h.journal.snapshot()).toBeNull();
    expect(h.storage.files).toEqual({ state: null, fixes: '' });
  });

  it('ignores a stop for another recording', async () => {
    const h = harness();
    h.start();
    await h.controller.idle();
    h.handle({ type: 'recording/stop', recordingId: 'other' });
    await h.controller.idle();
    expect(h.journal.snapshot()?.recordingId).toBe('ride-1');
    expect(await h.location.isStarted()).toBe(true);
  });
});

describe('streaming and replay', () => {
  it('streams stored fixes to the page in order once it has started', async () => {
    const h = harness();
    h.start();
    await h.controller.idle();
    h.journal.append([fix(STARTED_AT + 1000)]);
    h.journal.append([fix(STARTED_AT + 2000), fix(STARTED_AT + 3000)]);
    expect(h.receivedSeqs()).toEqual([1, 2, 3]);
    expect(
      h
        .ofType('recording/fixes')
        .flatMap((b) => b.fixes.map((f) => f?.timestamp)),
    ).toEqual([STARTED_AT + 1000, STARTED_AT + 2000, STARTED_AT + 3000]);
  });

  it('holds fixes while the app is in the background and sends the backlog in batches on return', async () => {
    const h = harness({ maxBatchSize: 2 });
    h.start();
    await h.controller.idle();
    h.controller.setAppActive(false);
    for (let s = 1; s <= 5; s++) h.journal.append([fix(STARTED_AT + s * 1000)]);
    expect(h.ofType('recording/fixes')).toEqual([]);
    h.controller.setAppActive(true);
    expect(
      h.ofType('recording/fixes').map((b) => [b.firstSeq, b.fixes.length]),
    ).toEqual([
      [1, 2],
      [3, 2],
      [5, 1],
    ]);
  });

  it('stops streaming to a page that went away; the recording carries on', async () => {
    const h = harness();
    h.start();
    await h.controller.idle();
    h.controller.pageReloaded();
    h.journal.append([fix(STARTED_AT + 1000)]);
    expect(h.ofType('recording/fixes')).toEqual([]);
    expect(h.journal.snapshot()?.lastSeq).toBe(1);
    expect(h.location.stop).not.toHaveBeenCalled();
  });

  it('replays after process loss: a new process and a new page get every unacknowledged fix', async () => {
    // The first process records, the page saves through seq 2, then the
    // app is killed.
    const first = harness();
    first.start();
    await first.controller.idle();
    first.journal.append([1, 2, 3].map((s) => fix(STARTED_AT + s * 1000)));
    first.handle({
      type: 'recording/ack',
      recordingId: 'ride-1',
      throughSeq: 2,
    });
    first.controller.dispose();
    // The task kept delivering in a headless context of its own.
    const headless = createRideJournal(first.storage);
    headless.append([4, 5].map((s) => fix(STARTED_AT + s * 1000)));

    // Relaunch moments later: a new journal over the same files, a new
    // controller.
    const second = harness({
      journal: createRideJournal(first.storage, {
        now: () => STARTED_AT + 6000,
      }),
      isStarted: true,
      maxBatchSize: 2,
    });
    await second.controller.recover();
    expect(second.location.start).not.toHaveBeenCalled();
    second.handle({ type: 'recording/sync', requestId: 1 });
    await tick();
    expect(second.ofType('recording/state')[0].recording).toMatchObject({
      recordingId: 'ride-1',
      lastSeq: 5,
      ackedSeq: 2,
    });
    second.handle({
      type: 'recording/replay',
      requestId: 2,
      recordingId: 'ride-1',
      afterSeq: 2,
    });
    await tick();
    expect(second.receivedSeqs()).toEqual([3, 4, 5]);
    expect(second.ofType('recording/replayed')).toEqual([
      {
        type: 'recording/replayed',
        requestId: 2,
        recordingId: 'ride-1',
        throughSeq: 5,
        isOpen: true,
      },
    ]);
    // Live fixes carry on from where the replay ended.
    second.journal.append([fix(STARTED_AT + 6000)]);
    expect(second.receivedSeqs()).toEqual([3, 4, 5, 6]);
  });

  it('replays from the first fix still stored when the page asks for older ones', async () => {
    const h = harness();
    h.start();
    await h.controller.idle();
    h.journal.append([1, 2, 3].map((s) => fix(STARTED_AT + s * 1000)));
    h.handle({ type: 'recording/ack', recordingId: 'ride-1', throughSeq: 2 });
    h.events.length = 0;
    h.handle({
      type: 'recording/replay',
      requestId: 9,
      recordingId: 'ride-1',
      afterSeq: 0,
    });
    await tick();
    expect(h.receivedSeqs()).toEqual([3]);
    // The acknowledged ones are not lost on the way: the page may go on.
    expect(h.ofType('recording/fixes')[0].afterSeq).toBe(0);
  });

  it('says a replayed recording is gone when it is', async () => {
    const h = harness();
    h.handle({
      type: 'recording/replay',
      requestId: 3,
      recordingId: 'gone',
      afterSeq: 7,
    });
    await tick();
    expect(h.ofType('recording/replayed')).toEqual([
      {
        type: 'recording/replayed',
        requestId: 3,
        recordingId: 'gone',
        throughSeq: 7,
        isOpen: false,
      },
    ]);
  });

  it('records pause boundaries and acknowledgements in the journal', async () => {
    const h = harness();
    h.start();
    await h.controller.idle();
    h.handle({
      type: 'recording/pause',
      recordingId: 'ride-1',
      at: STARTED_AT + 5000,
    });
    h.handle({
      type: 'recording/resume',
      recordingId: 'ride-1',
      at: STARTED_AT + 9000,
    });
    h.journal.append([4, 6, 10].map((s) => fix(STARTED_AT + s * 1000)));
    h.handle({ type: 'recording/ack', recordingId: 'ride-1', throughSeq: 1 });
    expect(h.journal.snapshot()).toMatchObject({
      lastSeq: 2,
      ackedSeq: 1,
      pauses: [{ startedAt: STARTED_AT + 5000, endedAt: STARTED_AT + 9000 }],
    });
  });
});

describe('a new ride with an interrupted one still uncollected', () => {
  it('keeps the interrupted ride and records the new one in the foreground', async () => {
    const storage = memoryJournalStorage();
    const first = createRideJournal(storage);
    first.open('killed', STARTED_AT, 'background');
    first.append([fix(STARTED_AT + 1000)]);
    first.interrupt();
    const h = harness({ journal: createRideJournal(storage) });
    await h.controller.recover();
    h.start('new-ride');
    await h.controller.idle();
    expect(h.journal.snapshot()).toMatchObject({
      recordingId: 'killed',
      status: 'interrupted',
      lastSeq: 1,
    });
    expect(h.location.requestPermission).not.toHaveBeenCalled();
    expect(h.location.start).not.toHaveBeenCalled();
    expect(h.ofType('recording/state')[0].recording).toMatchObject({
      recordingId: 'new-ride',
      mode: 'foreground',
    });
    // Ending the new ride leaves the old one alone.
    h.handle({ type: 'recording/stop', recordingId: 'new-ride' });
    await h.controller.idle();
    expect(h.journal.snapshot()?.recordingId).toBe('killed');
  });
});

describe('recover', () => {
  /** A recording an earlier runtime opened, read back `afterMs` later. */
  async function openRecording(afterMs = 1000) {
    const storage = memoryJournalStorage();
    const journal = createRideJournal(storage);
    journal.open('ride-1', STARTED_AT, 'background');
    return createRideJournal(storage, { now: () => STARTED_AT + afterMs });
  }

  it('does not restart a recording the app was killed during: it is interrupted, its fixes kept', async () => {
    const storage = memoryJournalStorage();
    const first = createRideJournal(storage);
    first.open('ride-1', STARTED_AT, 'background');
    first.append([fix(STARTED_AT + 1000), fix(STARTED_AT + 2000)]);
    const h = harness({
      journal: createRideJournal(storage),
      isStarted: false,
    });
    await h.controller.recover();
    expect(h.location.start).not.toHaveBeenCalled();
    expect(h.journal.snapshot()).toMatchObject({
      status: 'interrupted',
      lastSeq: 2,
    });
    // Nothing more is stored, even if a stray delivery arrives.
    h.journal.append([fix(STARTED_AT + 3000)]);
    expect(h.journal.snapshot()?.lastSeq).toBe(2);
    // The next page collects it: sync, replay, then stop.
    h.handle({ type: 'recording/sync', requestId: 1 });
    await tick();
    expect(h.ofType('recording/state')[0].recording?.status).toBe(
      'interrupted',
    );
    h.handle({
      type: 'recording/replay',
      requestId: 2,
      recordingId: 'ride-1',
      afterSeq: 0,
    });
    await tick();
    expect(h.receivedSeqs()).toEqual([1, 2]);
    h.handle({ type: 'recording/stop', recordingId: 'ride-1' });
    await h.controller.idle();
    expect(h.journal.snapshot()).toBeNull();
  });

  it('answers a sync that arrives during recovery only once recovery has settled', async () => {
    const isStarted = deferred<boolean>();
    const h = harness({ journal: await openRecording() });
    h.location.isStarted.mockImplementationOnce(() => isStarted.promise);
    const recovering = h.controller.recover();
    // The page asks before the host knows the task died with the app.
    h.handle({ type: 'recording/sync', requestId: 1 });
    h.handle({
      type: 'recording/replay',
      requestId: 2,
      recordingId: 'ride-1',
      afterSeq: 0,
    });
    await tick();
    expect(h.events).toEqual([]);

    isStarted.resolve(false);
    await recovering;
    await tick();
    expect(h.ofType('recording/state')[0].recording?.status).toBe(
      'interrupted',
    );
    expect(h.ofType('recording/replayed')).toHaveLength(1);
  });

  it('does not answer a page that went away while recovery ran', async () => {
    const isStarted = deferred<boolean>();
    const h = harness({ journal: await openRecording() });
    h.location.isStarted.mockImplementationOnce(() => isStarted.promise);
    const recovering = h.controller.recover();
    h.handle({ type: 'recording/sync', requestId: 1 });
    h.controller.pageReloaded();
    isStarted.resolve(false);
    await recovering;
    await tick();
    expect(h.events).toEqual([]);
  });

  it('keeps a recording whose task survived (the process or its service lived on)', async () => {
    const h = harness({ journal: await openRecording(), isStarted: true });
    await h.controller.recover();
    expect(h.journal.snapshot()?.status).toBe('recording');
    expect(h.location.start).not.toHaveBeenCalled();
    expect(h.location.stop).not.toHaveBeenCalled();
  });

  it('interrupts a recording whose task the OS restored after the process was killed', async () => {
    // Nothing stored for an hour, yet the task is registered: the OS
    // re-registered it at this launch.
    const h = harness({
      journal: await openRecording(ABANDONED_AFTER_MS + 60 * 60_000),
      isStarted: true,
    });
    await h.controller.recover();
    expect(h.journal.snapshot()?.status).toBe('interrupted');
    expect(h.location.stop).toHaveBeenCalledTimes(1);
  });

  it('never sends a batch across a hole in the numbering', async () => {
    const storage = memoryJournalStorage();
    const first = createRideJournal(storage);
    first.open('ride-1', STARTED_AT, 'background');
    first.append([1, 2, 3, 4].map((s) => fix(STARTED_AT + s * 1000)));
    const lines = storage.files.fixes.split('\n').filter(Boolean);
    lines[1] = '[2,garbled';
    storage.files.fixes = `${lines.join('\n')}\n`;
    const h = harness({
      journal: createRideJournal(storage, { now: () => STARTED_AT + 5000 }),
      isStarted: true,
    });
    await h.controller.recover();
    h.handle({
      type: 'recording/replay',
      requestId: 1,
      recordingId: 'ride-1',
      afterSeq: 0,
    });
    await tick();
    expect(h.ofType('recording/fixes').map((b) => b.firstSeq)).toEqual([1, 3]);
    expect(h.receivedSeqs()).toEqual([1, 3, 4]);
    // Each says what it follows on from, so the page knows 2 is not lost
    // on the way but gone, and does not wait for it.
    expect(h.ofType('recording/fixes').map((b) => b.afterSeq)).toEqual([0, 1]);
  });

  it('keeps answering after a journal write fails', async () => {
    const h = harness();
    h.start();
    await h.controller.idle();
    h.journal.append([fix(STARTED_AT + 1000)]);
    vi.spyOn(h.journal, 'acknowledge').mockImplementation(() => {
      throw new Error('ENOSPC');
    });
    expect(() =>
      h.handle({ type: 'recording/ack', recordingId: 'ride-1', throughSeq: 1 }),
    ).not.toThrow();
    expect(h.log).toHaveBeenCalledWith(
      'Recording storage failed',
      expect.any(Error),
    );
  });

  it('stops a task left running with nothing open', async () => {
    const h = harness({ isStarted: true });
    await h.controller.recover();
    expect(h.location.stop).toHaveBeenCalledTimes(1);
  });

  it('a stop after relaunch ends the recovered recording', async () => {
    const h = harness({ journal: await openRecording(), isStarted: true });
    await h.controller.recover();
    h.handle({ type: 'recording/stop', recordingId: 'ride-1' });
    await h.controller.idle();
    expect(h.journal.snapshot()).toBeNull();
    expect(h.location.stop).toHaveBeenCalledTimes(1);
  });
});

describe('the lock screen', () => {
  it('shows a background recording once started, follows pauses and clears on stop', async () => {
    const h = harness();
    h.start();
    await h.controller.idle();
    expect(h.lockScreen.calls).toEqual(['refresh']);
    h.handle({
      type: 'recording/pause',
      recordingId: 'ride-1',
      at: STARTED_AT + 1,
    });
    h.handle({
      type: 'recording/pause',
      recordingId: 'ride-1',
      at: STARTED_AT + 2,
    });
    h.handle({
      type: 'recording/resume',
      recordingId: 'ride-1',
      at: STARTED_AT + 3,
    });
    h.handle({ type: 'recording/stop', recordingId: 'ride-1' });
    expect(h.lockScreen.calls).toEqual([
      'refresh',
      'refresh', // the repeated pause changed nothing
      'refresh',
      'clear',
    ]);
  });

  it('shows nothing for a ride the page records in the foreground', async () => {
    const h = harness({ permission: false });
    h.start();
    await h.controller.idle();
    expect(h.lockScreen.calls).toEqual([]);
  });

  it('after a launch: clears what a killed app left, keeps a surviving recording', async () => {
    const lost = harness();
    lost.journal.open('ride-1', STARTED_AT, 'background');
    await lost.controller.recover();
    expect(lost.lockScreen.calls).toEqual(['clear']);

    const idle = harness();
    await idle.controller.recover();
    expect(idle.lockScreen.calls).toEqual(['clear']);

    const surviving = harness({ isStarted: true });
    surviving.journal.open('ride-1', STARTED_AT, 'background');
    await surviving.controller.recover();
    expect(surviving.lockScreen.calls).toEqual(['refresh']);
  });

  it('never lets a lock screen failure break recording', async () => {
    const h = harness();
    h.lockScreen.refresh = () => {
      throw new Error('ActivityKit said no');
    };
    h.start();
    await h.controller.idle();
    expect(h.journal.snapshot()?.status).toBe('recording');
    expect(h.log).toHaveBeenCalledWith(
      'Could not update the lock screen',
      expect.any(Error),
    );
  });
});
