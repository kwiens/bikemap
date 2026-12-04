// The host's half of ride recording: answers the page's `recording/*`
// commands, owns the background location task through an adapter, and moves
// stored fixes from the journal to the page.
//
// Pure logic. The task, its permissions and the files sit behind
// `BackgroundLocationAdapter` and `JournalStorage` (src/adapters/), so this
// runs under vitest.

import type { HostCommand, PageEvent } from '@bikemap/platform/native/protocol';
import type { RecordingSnapshot } from '@bikemap/platform/types';
import type { RideJournal } from './journal';
import type { LockScreen } from './lock-screen';

export interface BackgroundLocationAdapter {
  /**
   * "While using" location, sharing the foreground prompt. Nothing more: a
   * ride started in the foreground keeps its updates with the screen off
   * through the `location` background mode (iOS) and a foreground service
   * (Android), so the app never asks for "Always". Resolves false when
   * refused; the page's own watch then fails the same way and ends the ride.
   */
  requestPermission(): Promise<boolean>;
  /** Start the registered location task. Rejects when the OS refuses. */
  start(): Promise<void>;
  /** Stop it. Safe to call when it is not running. */
  stop(): Promise<void>;
  isStarted(): Promise<boolean>;
}

export type RecordingCommand = Extract<
  HostCommand,
  { type: `recording/${string}` }
>;

export interface RecordingControllerOptions {
  journal: RideJournal;
  location: BackgroundLocationAdapter;
  send: (event: PageEvent) => void;
  log?: (message: string, detail?: unknown) => void;
  /** Fixes per `recording/fixes` message. */
  maxBatchSize?: number;
  /** Time and distance on the lock screen while recording in the
   *  background. Told about every change the page makes; the location task
   *  refreshes it as fixes arrive. */
  lockScreen?: LockScreen;
  now?: () => number;
}

export interface RecordingController {
  handle(command: RecordingCommand): void;
  /** A new document, or none: the old page's requests have no one to answer
   *  and its live stream stops. The recording itself carries on. */
  pageReloaded(): void;
  /** The app moved to or from the foreground. Stored fixes stream to the
   *  page only in the foreground: a suspended WebView would queue them all. */
  setAppActive(isActive: boolean): void;
  /**
   * After a launch: bring the task back in line with the journal. A
   * recording whose task is no longer running was cut short when the app
   * was killed. Without background permission nothing could have kept it
   * going, and restarting it now would join two rides across the gap, so it
   * is marked `interrupted` and its fixes wait for the page to collect them
   * into crash recovery. So is one whose task the OS restored at launch
   * (expo-task-manager re-registers tasks that were running when the
   * process died). A recording whose task survived in this runtime carries
   * on, and a task running with nothing open is stopped.
   */
  recover(): Promise<void>;
  /** Wait for queued work; for tests. */
  idle(): Promise<void>;
  dispose(): void;
}

/** About 60 KB of JSON per message: a long replay goes in pieces rather
 *  than one string the WebView has to parse whole. */
export const MAX_FIX_BATCH = 500;

interface Attachment {
  generation: number;
  recordingId: string;
  /** Everything through this has been sent to this page. */
  streamedThroughSeq: number;
}

export function createRecordingController(
  options: RecordingControllerOptions,
): RecordingController {
  const { journal, location, send } = options;
  const log = options.log ?? (() => {});
  const maxBatchSize = options.maxBatchSize ?? MAX_FIX_BATCH;
  const lockScreen = options.lockScreen;
  const now = options.now ?? Date.now;

  function refreshLockScreen(): void {
    try {
      lockScreen?.refresh(now());
    } catch (error) {
      log('Could not update the lock screen', error);
    }
  }

  function clearLockScreen(): void {
    try {
      lockScreen?.clear();
    } catch (error) {
      log('Could not clear the lock screen', error);
    }
  }

  // Start and stop are serialised: a stop that arrives while a start waits
  // on a permission prompt runs after it, and the start checks `desired`
  // after every await so it can give up early.
  let queue: Promise<void> = Promise.resolve();
  // The recording the page last asked for; null after a stop. Set
  // synchronously by commands, read by queued work.
  let desired: string | null = journal.snapshot()?.recordingId ?? null;
  let pageGeneration = 0;
  let attached: Attachment | null = null;
  let isAppActive = true;
  let isDisposed = false;

  const stopListening = journal.onAppend(() => flush());

  // Settles once `recover()` has decided whether the open recording is still
  // running. Until then the journal can still say "recording" about a ride
  // the app was killed during, and a page told so would stop recording from
  // its own watch while nothing more is stored.
  let recovered: Promise<void> = Promise.resolve();

  /** Answer the current page about the journal once recovery has settled. */
  function afterRecovery(work: () => void): void {
    const generation = pageGeneration;
    void recovered.then(() => {
      if (!isDisposed && generation === pageGeneration) work();
    });
  }

  /**
   * Journal writes are synchronous file operations that throw when storage
   * fails (a full disk). Commands run inside the WebView's message handler,
   * where an uncaught error is fatal in a release build: log it instead.
   * The journal keeps its old state on disk, so nothing is half-applied.
   */
  function safely(work: () => void): void {
    try {
      work();
    } catch (error) {
      log('Recording storage failed', error);
    }
  }

  function enqueue(work: () => Promise<void>): void {
    queue = queue.then(work).catch((error) => {
      log('Recording command failed', error);
    });
  }

  function emit(event: PageEvent): void {
    if (!isDisposed) send(event);
  }

  function answerTo(generation: number, event: PageEvent): void {
    if (generation === pageGeneration) emit(event);
  }

  /** What a page recording from its own watch is told. Not stored: the
   *  page's checkpoint is the record of a foreground ride. */
  function foregroundSnapshot(
    recordingId: string,
    startedAt: number,
  ): RecordingSnapshot {
    return {
      recordingId,
      status: 'recording',
      mode: 'foreground',
      startedAt,
      lastSeq: 0,
      ackedSeq: 0,
      pauses: [],
      isTruncated: false,
    };
  }

  /** Send `fixesAfter(afterSeq)` in batches; returns the last seq sent. A
   *  batch carries only its first number, so it never spans a hole in the
   *  numbering (a garbled line the journal skipped on load). Each names the
   *  number it follows on from: the page can then tell such a hole, or
   *  fixes already dropped as acknowledged, from a batch lost on the way. */
  function sendFixes(recordingId: string, afterSeq: number): number {
    const fixes = journal.fixesAfter(afterSeq);
    let previousSeq = afterSeq;
    // Bounded by the fixes: each pass sends at least one.
    let start = 0;
    while (start < fixes.length) {
      let end = start + 1;
      while (
        end < fixes.length &&
        end - start < maxBatchSize &&
        fixes[end].seq === fixes[end - 1].seq + 1
      ) {
        end += 1;
      }
      const batch = fixes.slice(start, end);
      emit({
        type: 'recording/fixes',
        recordingId,
        firstSeq: batch[0].seq,
        afterSeq: previousSeq,
        fixes: batch.map((stored) => stored.fix),
      });
      previousSeq = batch[batch.length - 1].seq;
      start = end;
    }
    return fixes.length > 0 ? fixes[fixes.length - 1].seq : afterSeq;
  }

  /** Stream whatever the attached page has not been sent yet. */
  function flush(): void {
    if (isDisposed || !isAppActive || !attached) return;
    if (attached.generation !== pageGeneration) return;
    if (journal.snapshot()?.recordingId !== attached.recordingId) return;
    attached.streamedThroughSeq = sendFixes(
      attached.recordingId,
      attached.streamedThroughSeq,
    );
  }

  function attach(recordingId: string, streamedThroughSeq: number): void {
    attached = { generation: pageGeneration, recordingId, streamedThroughSeq };
  }

  async function stopTask(): Promise<void> {
    try {
      await location.stop();
    } catch (error) {
      log('Could not stop background location', error);
    }
  }

  function start(
    requestId: number,
    recordingId: string,
    startedAt: number,
  ): void {
    const generation = pageGeneration;
    const open = journal.snapshot();
    if (open?.recordingId === recordingId) {
      // The page asked again (it reloaded mid-start, or resent): no second
      // prompt, no restart.
      desired = recordingId;
      answerTo(generation, {
        type: 'recording/state',
        requestId,
        recording: open,
      });
      attach(recordingId, 0);
      flush();
      return;
    }
    desired = recordingId;
    const answerCancelled = () =>
      answerTo(generation, {
        type: 'recording/state',
        requestId,
        recording: null,
      });

    enqueue(async () => {
      if (desired !== recordingId) return answerCancelled();
      // Only one recording at a time. An interrupted one is the rest of a
      // ride the app was killed during, kept because the page could not
      // collect it yet (its save failed, or it did not answer); discarding
      // it would lose that ride. The new one records in the foreground and
      // the next page load collects the old one.
      const stale = journal.snapshot();
      if (stale?.status === 'interrupted') {
        log('Keeping an interrupted recording to collect', stale.recordingId);
        answerTo(generation, {
          type: 'recording/state',
          requestId,
          recording: foregroundSnapshot(recordingId, startedAt),
        });
        return;
      }
      // Any other is one the page has lost track of; it is starting afresh.
      if (stale) {
        log('Discarding an earlier recording', stale.recordingId);
        safely(() => journal.close());
        await stopTask();
      }

      let isGranted: boolean;
      try {
        isGranted = await location.requestPermission();
      } catch (error) {
        log('Location permission request failed', error);
        isGranted = false;
      }
      if (desired !== recordingId) return answerCancelled();
      if (!isGranted) {
        answerTo(generation, {
          type: 'recording/state',
          requestId,
          recording: foregroundSnapshot(recordingId, startedAt),
        });
        return;
      }

      // Open before starting, so a fix the task delivers at once is kept.
      try {
        journal.open(recordingId, startedAt, 'background');
      } catch (error) {
        // Nowhere to store fixes: the page records from its own watch.
        log('Could not open the recording journal', error);
        safely(() => journal.close(recordingId));
        if (desired !== recordingId) return answerCancelled();
        answerTo(generation, {
          type: 'recording/state',
          requestId,
          recording: foregroundSnapshot(recordingId, startedAt),
        });
        return;
      }
      try {
        await location.start();
      } catch (error) {
        log('Background location did not start', error);
        safely(() => journal.close(recordingId));
        if (desired !== recordingId) return answerCancelled();
        answerTo(generation, {
          type: 'recording/state',
          requestId,
          recording: foregroundSnapshot(recordingId, startedAt),
        });
        return;
      }
      if (desired !== recordingId) {
        safely(() => journal.close(recordingId));
        await stopTask();
        return answerCancelled();
      }
      // Now, in the foreground: iOS starts a Live Activity only from there.
      refreshLockScreen();
      answerTo(generation, {
        type: 'recording/state',
        requestId,
        recording: journal.snapshot(),
      });
      if (generation === pageGeneration) {
        attach(recordingId, 0);
        flush();
      }
    });
  }

  function stop(recordingId: string): void {
    if (desired === recordingId) desired = null;
    if (attached?.recordingId === recordingId) attached = null;
    // Stop storing at once; the OS call can follow.
    safely(() => journal.close(recordingId));
    if (journal.snapshot() === null) clearLockScreen();
    enqueue(async () => {
      // A newer recording's start is queued after this, and starts the
      // task again; an open one cannot exist here (start closes it first).
      if (journal.snapshot() === null) await stopTask();
    });
  }

  function replay(requestId: number, recordingId: string, afterSeq: number) {
    const open = journal.snapshot();
    if (open?.recordingId !== recordingId) {
      emit({
        type: 'recording/replayed',
        requestId,
        recordingId,
        throughSeq: afterSeq,
        isOpen: false,
      });
      return;
    }
    const throughSeq = Math.max(afterSeq, sendFixes(recordingId, afterSeq));
    emit({
      type: 'recording/replayed',
      requestId,
      recordingId,
      throughSeq,
      isOpen: true,
    });
    // Live fixes continue from here.
    attach(recordingId, throughSeq);
  }

  return {
    handle(command) {
      if (isDisposed) return;
      switch (command.type) {
        case 'recording/start':
          start(command.requestId, command.recordingId, command.startedAt);
          return;
        case 'recording/pause':
          safely(() => {
            if (journal.pause(command.recordingId, command.at)) {
              refreshLockScreen();
            }
          });
          return;
        case 'recording/resume':
          safely(() => {
            if (journal.resume(command.recordingId, command.at)) {
              refreshLockScreen();
            }
          });
          return;
        case 'recording/stop':
          stop(command.recordingId);
          return;
        case 'recording/ack':
          safely(() =>
            journal.acknowledge(command.recordingId, command.throughSeq),
          );
          return;
        case 'recording/sync':
          afterRecovery(() =>
            emit({
              type: 'recording/state',
              requestId: command.requestId,
              recording: journal.snapshot(),
            }),
          );
          return;
        case 'recording/replay':
          afterRecovery(() =>
            replay(command.requestId, command.recordingId, command.afterSeq),
          );
          return;
      }
    },

    pageReloaded() {
      pageGeneration += 1;
      attached = null;
      // A start still waiting on a prompt belongs to a page that is gone,
      // and nobody would ever stop it. An open recording is kept: that is
      // what the next page picks up.
      if (desired !== null && journal.snapshot()?.recordingId !== desired) {
        desired = null;
      }
    },

    setAppActive(isActive) {
      isAppActive = isActive;
      if (isActive) flush();
    },

    recover() {
      enqueue(async () => {
        const open = journal.snapshot();
        let isStarted = false;
        try {
          isStarted = await location.isStarted();
        } catch (error) {
          log('Could not read background location state', error);
        }
        if (!open) {
          // Also takes down a Live Activity a killed app left behind.
          clearLockScreen();
          if (isStarted) await stopTask();
          return;
        }
        if (open.status === 'interrupted') return clearLockScreen();
        // The process, or the Android foreground service with it, outlived
        // the screen that started the ride: it is still recording. A task
        // running for a recording an earlier runtime opened was restored by
        // the OS at launch, after the process was killed: that ride ended.
        if (isStarted && journal.isLive()) return refreshLockScreen();
        journal.interrupt();
        clearLockScreen();
        if (isStarted) await stopTask();
      });
      // `queue` never rejects: enqueue logs and swallows failures.
      recovered = queue;
      return queue;
    },

    idle() {
      return queue;
    },

    dispose() {
      if (isDisposed) return;
      isDisposed = true;
      attached = null;
      stopListening();
    },
  };
}
