'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

import type { RecordedRide, RidePoint, StoredRidePoint } from '../data/ride';
import { generateRideName, splitRideSegments } from '../data/ride';
import { MAP_EVENTS, dispatchMapEvent } from '../events';
import { onMapReady } from '../utils/map-ready';
import { usePlatform } from '@/platform/context';
import type {
  PositionError,
  PositionFix,
  RecordedFixBatch,
  RecordingPause,
  RecordingSnapshot,
  Unsubscribe,
} from '@/platform/types';
import {
  AUTO_PAUSE_FIX_COUNT,
  AUTO_PAUSE_SPEED_MPS,
  SEGMENT_GAP_MS,
} from '@/platform/ride-totals';
import {
  computeBounds,
  computeDistance,
  computeElevation,
  computeRideStats,
  haversineDistance,
  MAX_ACCURACY_M,
} from '../utils/ride-stats';
import {
  createLiveElevationAccumulator,
  ELEVATION_MAX_ALT_ACCURACY,
} from '@/utils/elevation';
import {
  saveInProgress,
  clearInProgress,
  loadInProgress,
  type InProgressRide,
} from '../utils/ride-storage';

type NotifyCallback = (message: string) => void;

// Shared with the Expo app, which folds the same rules into lock-screen
// time and distance (`addFix` in src/platform/ride-totals.ts).
// `useRideRecording.parity.test.ts` holds the two to the same numbers.
// If no GPS point arrives for this long, the app was likely backgrounded.
const BACKGROUND_GAP_THRESHOLD_MS = SEGMENT_GAP_MS;
const AUTO_PAUSE_SPEED = AUTO_PAUSE_SPEED_MPS;
const AUTO_PAUSE_COUNT = AUTO_PAUSE_FIX_COUNT;
const CHECKPOINT_INTERVAL_MS = 10_000;
// Replay requests per collection. A pass that leaves a number missing (a
// delivery lost on the way) asks again from it; one that keeps losing them
// gives up and leaves the host's copy in place.
const MAX_REPLAY_PASSES = 3;

/**
 * How collecting the host's stored fixes ended. `complete`: every one
 * through `throughSeq` is applied. `closed`: the host no longer has the
 * recording, so there is nothing left to collect. `failed`: the host did not
 * answer, or fixes it sent never arrived; its copy must be kept.
 */
type ReplayOutcome =
  | { kind: 'complete'; throughSeq: number }
  | { kind: 'closed' }
  | { kind: 'failed' };

async function tryDemCorrection(points: StoredRidePoint[]) {
  try {
    const { correctElevations } = await import('../utils/dem');
    const dem = await correctElevations(points);
    return { corrected: dem.corrected, deduplicated: dem.deduplicated };
  } catch {
    return { corrected: undefined, deduplicated: undefined };
  }
}

interface UseRideRecordingReturn {
  isRecording: boolean;
  isPaused: boolean;
  hasRecovery: boolean;
  /** The load-time check for a ride to adopt or recover has finished, so
   *  `isRecording` and `hasRecovery` describe this device. */
  isRestored: boolean;
  elapsedTime: number; // seconds
  liveDistance: number; // meters
  liveElevationGain: number; // meters
  startRecording: () => void;
  pauseRecording: () => void;
  resumeRecording: () => void;
  stopRecording: () => Promise<RecordedRide | null>;
  recoverRide: () => Promise<RecordedRide | null>;
  continueRide: () => Promise<void>;
  dismissRecovery: () => void;
}

export function useRideRecording(
  onNotify?: NotifyCallback,
): UseRideRecordingReturn {
  // Fixes come from the platform's shared watch (the location marker uses the
  // same one), so recording never starts a second GPS watch. Inside the
  // native shell the host may record in the background instead; then the
  // ride's points come from its stored fixes and the watch only feeds the
  // marker (see `isHostSourceRef`).
  const { positions, recording, rides, haptics } = usePlatform();
  const [isRecording, setIsRecording] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [hasRecovery, setHasRecovery] = useState(false);
  const [isRestored, setIsRestored] = useState(false);

  const [elapsedTime, setElapsedTime] = useState(0);
  const [liveDistance, setLiveDistance] = useState(0);
  const [liveElevationGain, setLiveElevationGain] = useState(0);
  const distanceRef = useRef(0);
  const elevationRef = useRef(createLiveElevationAccumulator());
  const pausedRef = useRef(false);
  const manualPauseRef = useRef(false); // true when user explicitly paused
  // When the manual pause began. The host can deliver fixes captured before
  // it after the rider has pressed Pause; those still belong to the ride.
  const manualPauseAtRef = useRef(0);
  const pausedTimeRef = useRef(0); // accumulated paused ms
  const pauseStartRef = useRef(0);
  const lowSpeedCountRef = useRef(0); // consecutive low-speed GPS readings
  const preserveProgressRef = useRef(false); // keep in-progress data if GPS fails during continue
  const gpsSessionRef = useRef(0); // invalidate callbacks already queued by a cleared watch
  const stoppingRef = useRef(false); // synchronous re-entry guard for stopRecording
  const isRecoveringRef = useRef(false); // synchronous re-entry guard for recoverRide
  const segmentBreakRef = useRef(false); // next GPS point follows a manual pause — don't bridge it
  // Timestamp of the newest fix considered, kept or auto-paused. Older
  // fixes are dropped: replayed host fixes overlap what the watch already
  // gave. (Equal ones pass: a browser may stamp two readings alike.)
  const lastFixTimestampRef = useRef(-Infinity);

  // Background recording (native shell). The id names this ride to the
  // host; the host numbers its stored fixes, and the page tracks the last
  // one it applied and the last one it told the host is saved.
  const recordingIdRef = useRef<string | null>(null);
  const isHostSourceRef = useRef(false);
  const lastAppliedSeqRef = useRef(0);
  const lastAckedSeqRef = useRef(0);
  const isReplayingRef = useRef(false);
  const replayRef = useRef<Promise<ReplayOutcome> | null>(null);
  // Batches that skipped numbers while a replay was running. Live ones the
  // host sent before it took up the replay are in the replay too, so they
  // wait for it; any whose `afterSeq` says the host no longer has the
  // numbers before them are applied once it ends.
  const heldBatchesRef = useRef<RecordedFixBatch[]>([]);
  // The load check below: whether the host is still recording a ride, or
  // has one to collect. A ride started meanwhile tells the host only once
  // it settles: the host discards a recording it still has open when
  // another starts, and that could be the ride the check is about to adopt.
  const loadCheckRef = useRef<Promise<void> | null>(null);
  // An adopted ride's redraw, waiting for the map.
  const stopWaitingForMapRef = useRef<(() => void) | null>(null);
  // Set while an interrupted recording's fixes are gathered into crash
  // recovery: no ride is on screen, so nothing is drawn.
  const isCollectingRef = useRef(false);
  // Start times of the manual pauses the host reported for an adopted or
  // collected ride. Its stored fixes skip the pause, and a fix after one
  // starts a new segment, as it would have live.
  const hostPauseStartsRef = useRef<number[]>([]);
  // The id the finished ride is saved under, chosen when the ride starts
  // and kept in its checkpoint: a Finish retried after the page died
  // between the store's commit and its answer replaces that ride rather
  // than saving it twice.
  const rideIdRef = useRef<string | null>(null);

  const saveIntervalRef = useRef<ReturnType<typeof setInterval> | undefined>(
    undefined,
  );
  const pointsRef = useRef<RidePoint[]>([]);
  const stopPositionsRef = useRef<Unsubscribe | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | undefined>(
    undefined,
  );
  const startTimeRef = useRef<number>(0);

  // Detect GPS gaps and request immediate fix when page becomes visible
  useEffect(() => {
    const handleVisibility = () => {
      if (document.visibilityState !== 'visible' || !isRecording) return;
      if (pausedRef.current) return;

      // While the host records in the background there is no gap: its
      // stored fixes are on their way.
      const lastPoint = pointsRef.current[pointsRef.current.length - 1];
      if (lastPoint && !isHostSourceRef.current) {
        const gap = Date.now() - lastPoint.timestamp;
        if (gap > BACKGROUND_GAP_THRESHOLD_MS) {
          onNotify?.('GPS paused while app was in background — gap in track');
        }
      }

      // Nudge the hardware for an immediate fix to shorten the gap; the
      // watch delivers the next point.
      positions.requestFix().catch(() => {});
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () =>
      document.removeEventListener('visibilitychange', handleVisibility);
  }, [isRecording, onNotify, positions]);

  // Warn before closing tab while recording
  useEffect(() => {
    if (!isRecording) return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [isRecording]);

  /**
   * Auto-pause (silent: it does not change the UI's isPaused). Advances the
   * pause state for a fix and says whether that fix is kept.
   */
  const passesAutoPause = useCallback(
    (speed: number | null, timestamp: number): boolean => {
      if (pausedRef.current) {
        // Currently auto-paused — check if moving again
        if (speed !== null && speed < AUTO_PAUSE_SPEED) return false;
        pausedTimeRef.current += Math.max(0, timestamp - pauseStartRef.current);
        pausedRef.current = false;
        lowSpeedCountRef.current = 0;
        segmentBreakRef.current = true;
      }

      // Not paused — check if we should auto-pause
      if (speed !== null && speed < AUTO_PAUSE_SPEED) {
        lowSpeedCountRef.current++;
        if (lowSpeedCountRef.current >= AUTO_PAUSE_COUNT) {
          pausedRef.current = true;
          pauseStartRef.current = timestamp;
          return false;
        }
      } else {
        lowSpeedCountRef.current = 0;
      }
      return true;
    },
    [],
  );

  /**
   * Add one fix to the ride: auto-pause, segment breaks, distance and
   * elevation. Times come from the fix, not the clock, so fixes the host
   * replays minutes later count exactly as they would have live. Returns the
   * point it added, or null. `isQuiet` leaves drawing it to the caller.
   */
  const applyFix = useCallback(
    (fix: PositionFix, isQuiet = false): RidePoint | null => {
      // Manual pause: drop what was captured during it. A fix captured
      // before it (a delayed host batch) is still part of the ride, but the
      // pause state below describes the present, not that fix's moment, so
      // it is judged on its own speed and leaves the pause untouched.
      const isBeforeManualPause =
        manualPauseRef.current && fix.timestamp < manualPauseAtRef.current;
      if (manualPauseRef.current && !isBeforeManualPause) return null;
      if (fix.timestamp < lastFixTimestampRef.current) return null;
      lastFixTimestampRef.current = fix.timestamp;
      const speed = fix.speed;

      if (isBeforeManualPause) {
        if (speed !== null && speed < AUTO_PAUSE_SPEED) return null;
      } else if (!passesAutoPause(speed, fix.timestamp)) {
        return null;
      }

      const prev = pointsRef.current[pointsRef.current.length - 1];
      // Bounded by the ride's manual pauses.
      const crossesHostPause =
        prev !== undefined &&
        hostPauseStartsRef.current.some(
          (startedAt) =>
            startedAt >= prev.timestamp && startedAt < fix.timestamp,
        );
      const startsNewSegment = Boolean(
        prev &&
          (segmentBreakRef.current ||
            crossesHostPause ||
            fix.timestamp - prev.timestamp > BACKGROUND_GAP_THRESHOLD_MS),
      );
      segmentBreakRef.current = false;

      const point: RidePoint = {
        lng: fix.lng,
        lat: fix.lat,
        altitude: fix.altitude,
        accuracy: fix.accuracy,
        speed: fix.speed,
        timestamp: fix.timestamp,
        ...(startsNewSegment && { segmentStart: true }),
      };
      pointsRef.current.push(point);

      // GPS is confirmed working — safe to clear progress on future cleanup
      preserveProgressRef.current = false;

      if (!isQuiet) {
        dispatchMapEvent(MAP_EVENTS.RIDE_RECORDING_UPDATE, {
          point: [point.lng, point.lat] as [number, number],
          segmentStart: startsNewSegment,
        });
      }

      // The first segment after a pause may cross unrecorded ground.
      const distanceMeters =
        prev && !startsNewSegment
          ? haversineDistance(prev.lat, prev.lng, point.lat, point.lng)
          : 0;
      if (
        prev &&
        point.accuracy < MAX_ACCURACY_M &&
        prev.accuracy < MAX_ACCURACY_M
      ) {
        distanceRef.current += distanceMeters;
        setLiveDistance(distanceRef.current);
      }

      const altitude =
        fix.altitudeAccuracy === null ||
        fix.altitudeAccuracy <= ELEVATION_MAX_ALT_ACCURACY
          ? point.altitude
          : null;
      setLiveElevationGain(
        elevationRef.current.add(altitude, distanceMeters, startsNewSegment),
      );
      return point;
    },
    [passesAutoPause],
  );

  /** Redraw the whole live track at once, after a batch. */
  const drawTrack = useCallback(() => {
    const segments = splitRideSegments(pointsRef.current).map((segment) =>
      segment.map((pt) => [pt.lng, pt.lat] as [number, number]),
    );
    dispatchMapEvent(MAP_EVENTS.RIDE_RECORDING_UPDATE, { segments });
  }, []);

  /** Apply a batch of the host's stored fixes, skipping any already
   *  applied. */
  const applyBatch = useCallback(
    (batch: RecordedFixBatch) => {
      let added = 0;
      const isQuiet = batch.fixes.length > 1 || isCollectingRef.current;
      batch.fixes.forEach((fix, index) => {
        const seq = batch.firstSeq + index;
        if (seq <= lastAppliedSeqRef.current) return;
        lastAppliedSeqRef.current = seq;
        // The host never stores two fixes with one timestamp, so an equal
        // one is the watch's copy of the same reading.
        if (!fix || fix.timestamp <= lastFixTimestampRef.current) return;
        if (applyFix(fix, isQuiet)) added += 1;
      });
      if (isQuiet && added > 0 && !isCollectingRef.current) drawTrack();
    },
    [applyFix, drawTrack],
  );

  /** Whether a batch continues from the last fix applied. One that skips
   *  numbers the host still holds would let the next acknowledgement
   *  delete the fixes that never arrived. */
  const followsLastApplied = useCallback(
    (batch: RecordedFixBatch) =>
      (batch.afterSeq ?? batch.firstSeq - 1) <= lastAppliedSeqRef.current,
    [],
  );

  /** Ask the host for every stored fix after the last one applied. One at
   *  a time: a caller arriving mid-replay (Finish) waits for that one. */
  const replayFromHost = useCallback((): Promise<ReplayOutcome> => {
    const recordingId = recordingIdRef.current;
    if (!recordingId) return Promise.resolve({ kind: 'closed' });
    if (replayRef.current) return replayRef.current;
    isReplayingRef.current = true;
    heldBatchesRef.current = [];
    const replay = (async (): Promise<ReplayOutcome> => {
      for (let pass = 0; pass < MAX_REPLAY_PASSES; pass += 1) {
        let throughSeq: number | null;
        try {
          throughSeq = await recording.replay(
            recordingId,
            lastAppliedSeqRef.current,
          );
        } catch {
          return { kind: 'failed' };
        }
        if (recordingIdRef.current !== recordingId) return { kind: 'failed' };
        if (throughSeq === null) return { kind: 'closed' };
        // Every batch of the replay has been sent (they come before its
        // answer). A held one that now continues from the last applied fix
        // starts past numbers the host says it no longer has; any other
        // still follows a delivery that never arrived.
        const held = heldBatchesRef.current;
        heldBatchesRef.current = [];
        held.sort((a, b) => a.firstSeq - b.firstSeq);
        for (const batch of held) {
          if (batch.recordingId === recordingId && followsLastApplied(batch)) {
            applyBatch(batch);
          }
        }
        if (lastAppliedSeqRef.current >= throughSeq) {
          return { kind: 'complete', throughSeq };
        }
      }
      return { kind: 'failed' };
    })().finally(() => {
      heldBatchesRef.current = [];
      isReplayingRef.current = false;
      replayRef.current = null;
    });
    replayRef.current = replay;
    return replay;
  }, [recording, applyBatch, followsLastApplied]);

  // Stored fixes from the host: live while the app is in the foreground,
  // and the backlog when it returns or when the page asks for a replay.
  useEffect(() => {
    return recording.onFixes((batch: RecordedFixBatch) => {
      if (batch.recordingId !== recordingIdRef.current) return;
      if (stoppingRef.current && !isReplayingRef.current) return;
      // A batch that skips numbers the host did not report missing means
      // one was lost on the way (a delivery into a suspended page); fetch
      // them all again in order. During a replay it waits for the replay
      // instead: applying a live batch past the gap would make the replay's
      // fixes for the gap look already applied, and the next
      // acknowledgement would delete them.
      if (!followsLastApplied(batch)) {
        if (isReplayingRef.current) heldBatchesRef.current.push(batch);
        else void replayFromHost();
        return;
      }
      applyBatch(batch);
    });
  }, [recording, applyBatch, followsLastApplied, replayFromHost]);

  const releaseGpsWatchAndTimers = useCallback(() => {
    gpsSessionRef.current += 1;
    stopPositionsRef.current?.();
    stopPositionsRef.current = null;
    if (timerRef.current !== undefined) {
      clearInterval(timerRef.current);
      timerRef.current = undefined;
    }
    if (saveIntervalRef.current !== undefined) {
      clearInterval(saveIntervalRef.current);
      saveIntervalRef.current = undefined;
    }
  }, []);

  /** Save the ride so far, then tell the host it may drop what is saved. */
  const checkpoint = useCallback((): Promise<void> => {
    const recordingId = recordingIdRef.current;
    const throughSeq = lastAppliedSeqRef.current;
    const data: InProgressRide = {
      startTime: startTimeRef.current,
      points: pointsRef.current,
      pausedMs: pausedTimeRef.current,
      savedAt: Date.now(),
      ...(rideIdRef.current && { rideId: rideIdRef.current }),
      ...(recordingId && { recordingId, lastAppliedSeq: throughSeq }),
    };
    return saveInProgress(data).then(() => {
      if (
        recordingId &&
        recordingIdRef.current === recordingId &&
        throughSeq > lastAckedSeqRef.current
      ) {
        lastAckedSeqRef.current = throughSeq;
        recording.acknowledge(recordingId, throughSeq);
      }
    });
  }, [recording]);

  // The single exit from a recording session. Every path out — Finish, a too
  // short ride, a failed save, a fatal GPS error — ends here, and this is the
  // only place RIDE_RECORDING_STOP is dispatched: the map relies on that event
  // to drop the live track, release the wake lock, stop trail auto-detect and
  // restore its controls. A path that skipped it left the map stuck in
  // recording mode with no recorder behind it.
  const cleanup = useCallback(
    (
      stopDetail: { rideId?: string } = {},
      { shouldKeepHostRecording = false } = {},
    ) => {
      releaseGpsWatchAndTimers();
      // The host's copy goes once the ride's points are on the page's side
      // (saved, or in the in-progress record). A path that could not get
      // them there keeps it for the next load to collect.
      const recordingId = recordingIdRef.current;
      recordingIdRef.current = null;
      rideIdRef.current = null;
      isHostSourceRef.current = false;
      if (recordingId && !shouldKeepHostRecording) recording.stop(recordingId);
      if (preserveProgressRef.current) {
        preserveProgressRef.current = false;
        setHasRecovery(true); // re-show recovery banner so user can retry or save
      } else {
        void clearInProgress();
        setHasRecovery(false);
      }
      setIsRecording(false);
      setIsPaused(false);
      setElapsedTime(0);
      setLiveDistance(0);
      setLiveElevationGain(0);
      segmentBreakRef.current = false;
      dispatchMapEvent(MAP_EVENTS.RIDE_RECORDING_STOP, stopDetail);
    },
    [recording, releaseGpsWatchAndTimers],
  );

  // Shared: start GPS watch, elapsed timer, and periodic save
  const startGpsWatchAndTimers = useCallback(() => {
    const session = ++gpsSessionRef.current;
    // Set if the provider fails inside subscribe(), before we hold its stop
    // function: cleanup() has already run, so the rest of startup must not.
    let hasFailedDuringSubscribe = false;
    // Warn once per loss of signal, not on every error while it lasts.
    let isSignalLost = false;
    // A fatal error ends the session once.
    let hasEnded = false;
    const stopPositions = positions.subscribe(
      (fix) => {
        if (session !== gpsSessionRef.current) return;
        isSignalLost = false;
        // The host's stored fixes are the ride while it records in the
        // background; this watch then only feeds the location marker.
        if (isHostSourceRef.current) return;
        applyFix(fix);
      },
      (error: PositionError, isFatal: boolean) => {
        if (session !== gpsSessionRef.current) return;
        // A timeout is transient; the watch keeps going.
        if (error.code === 'timeout') return;
        if (!isFatal) {
          // Signal lost mid-ride: the stream keeps the watch running and the
          // next fix resumes the track, so the ride carries on.
          if (!isSignalLost) {
            onNotify?.('GPS signal lost — still recording');
            haptics.play('warning');
          }
          isSignalLost = true;
          segmentBreakRef.current = true;
          return;
        }
        // Permission denied or no provider: the ride cannot continue. A
        // rider who was already moving gets the same warning as for a lost
        // signal; one whose ride never got a fix only sees the message.
        if (pointsRef.current.length > 0) haptics.play('warning');
        hasFailedDuringSubscribe = true;
        if (hasEnded) return;
        hasEnded = true;
        const message =
          error.code === 'permission-denied'
            ? 'Location permission denied — cannot record ride'
            : 'GPS unavailable — check your device settings';
        const end = async (replayed?: ReplayOutcome) => {
          // Finish, already under way, ends the session itself.
          if (stoppingRef.current || session !== gpsSessionRef.current) {
            onNotify?.(message);
            return;
          }
          // The host still holds fixes the page never got.
          let shouldKeepHostRecording = replayed?.kind === 'failed';
          // Keep what was recorded so far: the periodic save may be up to
          // ten seconds behind, and cleanup() would otherwise clear the
          // in-progress record and lose the ride. The recovery banner
          // offers "Save it".
          if (pointsRef.current.length >= 2) {
            // Holds off Finish and Record while the save runs, and stops
            // queued GPS callbacks adding points it would not include.
            stoppingRef.current = true;
            releaseGpsWatchAndTimers();
            try {
              await checkpoint();
            } catch (error) {
              // Nothing newer than the last checkpoint is on the page's
              // side: the host's copy is the only one of the rest.
              console.error('Failed to save the ride before ending:', error);
              shouldKeepHostRecording = true;
            } finally {
              stoppingRef.current = false;
            }
            preserveProgressRef.current = true;
          }
          cleanup({}, { shouldKeepHostRecording });
          onNotify?.(message);
        };
        // cleanup() tells the host to delete its copy: first collect what
        // it stored that has not reached the page yet.
        if (isHostSourceRef.current && recordingIdRef.current) {
          void replayFromHost().then(end);
        } else {
          void end();
        }
      },
    );
    if (hasFailedDuringSubscribe) {
      stopPositions();
      return;
    }
    stopPositionsRef.current = stopPositions;

    // Start elapsed time counter
    timerRef.current = setInterval(() => {
      const paused = pausedRef.current
        ? pausedTimeRef.current +
          Math.max(0, Date.now() - pauseStartRef.current)
        : pausedTimeRef.current;
      const next = Math.floor(
        (Date.now() - startTimeRef.current - paused) / 1000,
      );
      setElapsedTime((prev) => (prev === next ? prev : next));
    }, 1000);

    // Periodically save in-progress data for crash recovery
    saveIntervalRef.current = setInterval(() => {
      if (pointsRef.current.length > 0) {
        checkpoint().catch(() => {});
      }
    }, CHECKPOINT_INTERVAL_MS);

    dispatchMapEvent(MAP_EVENTS.RIDE_RECORDING_START);
  }, [
    applyFix,
    checkpoint,
    cleanup,
    haptics,
    onNotify,
    positions,
    releaseGpsWatchAndTimers,
    replayFromHost,
  ]);

  /** Reset everything a new ride (or an adopted one) starts from. */
  const resetRideState = useCallback(() => {
    pointsRef.current = [];
    distanceRef.current = 0;
    elevationRef.current = createLiveElevationAccumulator();
    pausedRef.current = false;
    manualPauseRef.current = false;
    manualPauseAtRef.current = 0;
    pausedTimeRef.current = 0;
    pauseStartRef.current = 0;
    lowSpeedCountRef.current = 0;
    segmentBreakRef.current = false;
    lastFixTimestampRef.current = -Infinity;
    isHostSourceRef.current = false;
    lastAppliedSeqRef.current = 0;
    lastAckedSeqRef.current = 0;
    hostPauseStartsRef.current = [];
    rideIdRef.current = null;
  }, []);

  /**
   * Take up the host's manual pauses for a ride rebuilt from a checkpoint
   * and its stored fixes. Pauses that ended after `countedThrough` are not
   * in the checkpoint's paused time yet (one still open is applied after
   * the replay). Each pause also breaks the track, by fix timestamp.
   */
  const restoreHostPauses = useCallback(
    (pauses: readonly RecordingPause[], countedThrough: number) => {
      hostPauseStartsRef.current = pauses.map((pause) => pause.startedAt);
      for (const pause of pauses) {
        if (pause.endedAt === null || pause.endedAt <= countedThrough) continue;
        pausedTimeRef.current += Math.max(0, pause.endedAt - pause.startedAt);
      }
    },
    [],
  );

  /**
   * Ask the host to record `recordingId` in the background, after `before`
   * and after the load check: a ride the check adopts instead replaces this
   * one, and the host must not be told to discard it first.
   */
  const startHostRecording = useCallback(
    (recordingId: string, startedAt: number, before?: Promise<unknown>) => {
      void Promise.all([before, loadCheckRef.current])
        .then(() => {
          if (recordingIdRef.current !== recordingId) return;
          if (!recording.isBackgroundCapable()) return;
          return recording.start(recordingId, startedAt).then((mode) => {
            if (recordingIdRef.current !== recordingId) return;
            isHostSourceRef.current = mode === 'background';
          });
        })
        .catch(() => {});
    },
    [recording],
  );

  const startRecording = useCallback(() => {
    // Not before the load check: it may yet find an unfinished ride whose
    // checkpoint this one would overwrite.
    if (!isRestored) return;
    if (isRecording || stoppingRef.current || recordingIdRef.current) return;

    resetRideState();
    startTimeRef.current = Date.now();
    const recordingId = crypto.randomUUID();
    recordingIdRef.current = recordingId;
    rideIdRef.current = crypto.randomUUID();

    setElapsedTime(0);
    setLiveDistance(0);
    setLiveElevationGain(0);
    setIsRecording(true);
    setIsPaused(false);

    startGpsWatchAndTimers();

    // The watch records from the first fix; the host takes over once it
    // has its permission and its task running, and its fixes that overlap
    // the watch's are dropped by timestamp.
    startHostRecording(recordingId, startTimeRef.current);
  }, [
    isRecording,
    isRestored,
    resetRideState,
    startGpsWatchAndTimers,
    startHostRecording,
  ]);

  const pauseRecording = useCallback(() => {
    if (!isRecording || manualPauseRef.current) return;
    manualPauseRef.current = true;
    const at = Date.now();
    manualPauseAtRef.current = at;
    if (!pausedRef.current) {
      pausedRef.current = true;
      pauseStartRef.current = at;
    }
    if (recordingIdRef.current) recording.pause(recordingIdRef.current, at);
    setIsPaused(true);
  }, [isRecording, recording]);

  const resumeRecording = useCallback(() => {
    if (!isRecording || !pausedRef.current) return;
    const at = Date.now();
    manualPauseRef.current = false;
    pausedTimeRef.current += Math.max(0, at - pauseStartRef.current);
    pausedRef.current = false;
    lowSpeedCountRef.current = 0;
    // The user may have moved while paused (points were dropped) — don't let
    // the first post-resume segment bridge the gap into distance/elevation.
    segmentBreakRef.current = true;
    if (recordingIdRef.current) recording.resume(recordingIdRef.current, at);
    setIsPaused(false);
  }, [isRecording, recording]);

  /**
   * Build a RecordedRide from GPS points.
   * @param id            The ride's id: a retried save must reuse it
   * @param points        Full GPS points (used for time, distance, speed, and bounds)
   * @param demCorrected  Optional: all points with DEM altitude (stored in the ride)
   * @param demDeduped    Optional: pixel-deduplicated subset (used for elevation stats only)
   */
  function buildRide(
    id: string,
    points: RidePoint[],
    startTime: number,
    endTime: number,
    demCorrected?: {
      lat: number;
      lng: number;
      altitude: number | null;
      timestamp: number;
      segmentStart?: boolean;
    }[],
    demDeduped?: {
      lat: number;
      lng: number;
      altitude: number | null;
      segmentStart?: boolean;
    }[],
  ): RecordedRide {
    const stats = computeRideStats(points);

    // Override elevation stats from deduplicated DEM points
    if (demDeduped && demDeduped.length >= 2) {
      const elev = computeElevation(
        demDeduped.map((p, i) => ({
          ...p,
          accuracy: 5,
          speed: 3,
          timestamp: i,
        })),
      );
      stats.elevationGain = elev.gain;
      stats.elevationLoss = elev.loss;
      stats.elevationMin = elev.min;
      stats.elevationMax = elev.max;
    }

    const bounds = computeBounds(points) ?? [0, 0, 0, 0];
    // Store DEM-corrected altitudes when available so saved rides
    // and elevation profiles use terrain elevation, not noisy GPS.
    const source = demCorrected ?? points;
    const storedPoints: StoredRidePoint[] = source.map(
      ({ lng, lat, altitude, timestamp, segmentStart }) => ({
        lng,
        lat,
        altitude,
        timestamp,
        ...(segmentStart && { segmentStart: true }),
      }),
    );
    return {
      id,
      name: generateRideName(startTime),
      startTime,
      endTime,
      points: storedPoints,
      stats,
      bounds,
    };
  }

  const stopRecording = useCallback(async (): Promise<RecordedRide | null> => {
    // isRecording is React state and doesn't flip until cleanup(), which runs
    // after two awaits — a second Finish tap in that window would save a
    // duplicate ride. The ref guards synchronously.
    if (!isRecording || stoppingRef.current) return null;
    stoppingRef.current = true;
    const endTime = Date.now();

    try {
      // Anything the host stored that has not reached the page yet belongs
      // in the ride. Stopping the host deletes it, so collect it first.
      // No timeout of its own: the replay gives up only when the host stops
      // sending (RecordingService.replay), never in the middle of a long
      // backlog, which `stop` below would then delete.
      if (recordingIdRef.current && isHostSourceRef.current) {
        const replayed = await replayFromHost();
        if (replayed.kind === 'failed') {
          // The ride carries on, host copy and all: Finish can be tried
          // again, and a reload adopts it.
          onNotify?.("Couldn't collect the whole ride yet — try Finish again");
          return null;
        }
      }
      // Freeze the session before any further asynchronous work. Queued GPS
      // callbacks must not append points or dispatch a second stop while
      // Finish is saving.
      releaseGpsWatchAndTimers();

      if (pointsRef.current.length < 2) {
        cleanup();
        onNotify?.('Ride too short to save — keep recording longer');
        return null;
      }

      const points = [...pointsRef.current];
      // Finish can happen before the periodic checkpoint. Persist the final
      // snapshot so a failed save can recover even a ride under ten seconds.
      const isCheckpointSaved = await checkpoint().then(
        () => true,
        () => false,
      );
      const { corrected, deduplicated } = await tryDemCorrection(points);
      const ride = buildRide(
        rideIdRef.current ?? crypto.randomUUID(),
        points,
        startTimeRef.current,
        endTime,
        corrected,
        deduplicated,
      );

      try {
        await rides.save(ride);
      } catch (error) {
        // Save failed (quota, private browsing, ...) — still tear down the
        // watch/timers/UI, but keep the in-progress record so the recovery
        // banner offers a retry.
        console.error('Failed to save ride:', error);
        preserveProgressRef.current = true;
        // Saved nowhere on the page's side: the host's copy is kept.
        cleanup({}, { shouldKeepHostRecording: !isCheckpointSaved });
        onNotify?.('Could not save your ride — open Rides to recover it.');
        return null;
      }
      // The ride is safely stored, so the in-progress record must go even if
      // a continued ride never got its first fix (which is what normally
      // clears this flag). Otherwise the banner would offer the saved ride
      // for recovery again and "Save it" would store a duplicate.
      preserveProgressRef.current = false;
      cleanup({ rideId: ride.id });
      onNotify?.('Ride saved!');
      haptics.play('success');

      return ride;
    } finally {
      stoppingRef.current = false;
    }
  }, [
    isRecording,
    checkpoint,
    cleanup,
    haptics,
    onNotify,
    releaseGpsWatchAndTimers,
    replayFromHost,
    rides,
  ]);

  /**
   * Pick up a ride the host is still recording: the page was reloaded or
   * its process killed while the host carried on. The saved checkpoint
   * supplies the points up to its last save, the host replays the rest.
   */
  const adoptHostRecording = useCallback(
    async (open: RecordingSnapshot, saved: InProgressRide | null) => {
      const isSameRide = saved?.recordingId === open.recordingId;
      releaseGpsWatchAndTimers();
      resetRideState();
      const points = isSameRide && saved ? [...saved.points] : [];
      pointsRef.current = points;
      startTimeRef.current =
        isSameRide && saved ? saved.startTime : open.startedAt;
      pausedTimeRef.current = (isSameRide && saved?.pausedMs) || 0;
      restoreHostPauses(open.pauses, pausesCountedThrough(saved, isSameRide));
      rideIdRef.current = (isSameRide && saved?.rideId) || crypto.randomUUID();
      lastAppliedSeqRef.current = (isSameRide && saved?.lastAppliedSeq) || 0;
      lastAckedSeqRef.current = Math.min(
        lastAppliedSeqRef.current,
        open.ackedSeq,
      );
      lastFixTimestampRef.current =
        points.length > 0 ? points[points.length - 1].timestamp : -Infinity;
      distanceRef.current = computeDistance(points);
      const elev = computeElevation(points);
      elevationRef.current = createLiveElevationAccumulator(elev);
      recordingIdRef.current = open.recordingId;
      isHostSourceRef.current = open.mode === 'background';
      // Like continueRide: if GPS fails at once, keep the checkpoint.
      preserveProgressRef.current = true;

      setLiveDistance(distanceRef.current);
      setLiveElevationGain(elev.gain);
      setHasRecovery(false);
      setIsRecording(true);
      setIsPaused(false);
      if (points.length > 0) drawTrack();

      startGpsWatchAndTimers();
      await replayFromHost();
      if (recordingIdRef.current !== open.recordingId) return;
      // This runs on load, usually before the map exists, and the map drops
      // track updates until then; live fixes after it only add to the track.
      // Draw the whole ride once the map is ready.
      stopWaitingForMapRef.current?.();
      stopWaitingForMapRef.current = onMapReady(() => {
        stopWaitingForMapRef.current = null;
        if (recordingIdRef.current === open.recordingId) drawTrack();
      });
      // Paused only now: the replay may carry fixes from before the pause.
      if (open.status === 'paused') {
        const pause = open.pauses[open.pauses.length - 1];
        manualPauseRef.current = true;
        manualPauseAtRef.current = pause?.startedAt ?? Date.now();
        pausedRef.current = true;
        pauseStartRef.current = manualPauseAtRef.current;
        setIsPaused(true);
      }
    },
    [
      drawTrack,
      releaseGpsWatchAndTimers,
      replayFromHost,
      resetRideState,
      restoreHostPauses,
      startGpsWatchAndTimers,
    ],
  );

  // Read through a ref: the load check below runs once per mount, and the
  // callback's identity follows `onNotify`, which callers pass inline.
  const adoptHostRecordingRef = useRef(adoptHostRecording);
  adoptHostRecordingRef.current = adoptHostRecording;

  /**
   * The app was killed mid-ride, and without background permission the
   * recording ended there. Gather what the host stored into the in-progress
   * record, then offer the usual crash recovery ("Continue" / "Save it").
   * The host's copy is deleted only once the page's is saved.
   */
  const collectInterrupted = useCallback(
    async (open: RecordingSnapshot, saved: InProgressRide | null) => {
      const isSameRide = saved?.recordingId === open.recordingId;
      resetRideState();
      pointsRef.current = isSameRide && saved ? [...saved.points] : [];
      startTimeRef.current =
        isSameRide && saved ? saved.startTime : open.startedAt;
      pausedTimeRef.current = (isSameRide && saved?.pausedMs) || 0;
      restoreHostPauses(open.pauses, pausesCountedThrough(saved, isSameRide));
      const rideId = (isSameRide && saved?.rideId) || crypto.randomUUID();
      lastAppliedSeqRef.current = (isSameRide && saved?.lastAppliedSeq) || 0;
      const last = pointsRef.current[pointsRef.current.length - 1];
      lastFixTimestampRef.current = last ? last.timestamp : -Infinity;
      recordingIdRef.current = open.recordingId;
      isCollectingRef.current = true;
      let replayed: ReplayOutcome;
      try {
        replayed = await replayFromHost();
      } finally {
        isCollectingRef.current = false;
        recordingIdRef.current = null;
      }
      const points = pointsRef.current;
      const data: InProgressRide = {
        startTime: startTimeRef.current,
        points,
        pausedMs: pausedTimeRef.current,
        savedAt: Date.now(),
        rideId,
        recordingId: open.recordingId,
        lastAppliedSeq: lastAppliedSeqRef.current,
      };
      resetRideState();
      setLiveDistance(0);
      setLiveElevationGain(0);
      const isWorthKeeping = points.length >= 2;
      try {
        if (isWorthKeeping) await saveInProgress(data);
      } catch (error) {
        // Keep the host's copy for the next load to try again.
        console.error('Failed to save the interrupted ride:', error);
        return;
      }
      // A host that did not answer, or whose fixes did not all arrive,
      // keeps its copy too.
      if (replayed.kind !== 'failed') recording.stop(open.recordingId);
      // Too little to keep leaves any other ride's record where it was.
      if (isWorthKeeping || (saved && saved.points.length >= 2)) {
        setHasRecovery(true);
      }
    },
    [recording, replayFromHost, resetRideState, restoreHostPauses],
  );
  const collectInterruptedRef = useRef(collectInterrupted);
  collectInterruptedRef.current = collectInterrupted;

  // On load: a ride the host is still recording takes precedence; one it
  // stopped recording when the app was killed becomes crash recovery;
  // otherwise offer to recover what the last page left.
  useEffect(() => {
    let isCancelled = false;
    const loadCheck = (async () => {
      let saved: InProgressRide | null = null;
      try {
        saved = await loadInProgress();
      } catch (error) {
        console.error('Failed to load ride recovery state:', error);
      }
      // Not gated on isBackgroundCapable(): Android can announce the host
      // after this runs, and `sync` itself waits for it (a browser answers
      // null at once).
      const open = await recording.sync().catch(() => null);
      if (isCancelled) return;
      // A ride already on screen: Record waits for this check, so that is
      // one an earlier run of this effect left (a Strict Mode or Fast
      // Refresh remount), and the host may not have been told about it.
      const hasStartedRide = recordingIdRef.current !== null;
      try {
        if (open?.status === 'interrupted') {
          // Collecting would take over the recorder's state. The host keeps
          // the interrupted recording while the new ride records, and the
          // next load collects it.
          if (!hasStartedRide) await collectInterruptedRef.current(open, saved);
        } else if (open) {
          // A ride the host kept recording is the rider's ride; one started
          // seconds ago gives way to it.
          await adoptHostRecordingRef.current(open, saved);
        } else if (saved && saved.points.length >= 2 && !hasStartedRide) {
          setHasRecovery(true);
        }
      } finally {
        if (!isCancelled) setIsRestored(true);
      }
    })();
    loadCheckRef.current = loadCheck;
    void loadCheck.finally(() => {
      if (loadCheckRef.current === loadCheck) loadCheckRef.current = null;
    });
    return () => {
      isCancelled = true;
    };
  }, [recording]);

  const recoverRide = useCallback(async (): Promise<RecordedRide | null> => {
    // Building the ride awaits IndexedDB and DEM tiles; a second tap on
    // "Save it" in that window would store the same ride twice.
    if (isRecoveringRef.current) return null;
    isRecoveringRef.current = true;
    try {
      const data = await loadInProgress();
      if (!data || data.points.length < 2) {
        await clearInProgress();
        setHasRecovery(false);
        return null;
      }

      const points = data.points;
      const { corrected, deduplicated } = await tryDemCorrection(points);
      const ride = buildRide(
        data.rideId ?? crypto.randomUUID(),
        points,
        data.startTime,
        points[points.length - 1].timestamp,
        corrected,
        deduplicated,
      );

      await rides.save(ride);
      await clearInProgress();
      setHasRecovery(false);
      return ride;
    } finally {
      isRecoveringRef.current = false;
    }
  }, [rides]);

  const continueRide = useCallback(async () => {
    if (!isRestored) return;
    if (isRecording || stoppingRef.current || recordingIdRef.current) return;
    const data = await loadInProgress();
    if (!data || data.points.length < 2) {
      await clearInProgress();
      setHasRecovery(false);
      return;
    }

    // Pre-load saved points and restore accumulated stats
    resetRideState();
    pointsRef.current = [...data.points];
    startTimeRef.current = data.startTime;
    const lastPoint = data.points[data.points.length - 1];
    lastFixTimestampRef.current = lastPoint.timestamp;

    // Paused time so far, plus the gap between the last saved point and now
    pausedTimeRef.current =
      (data.pausedMs ?? 0) + Math.max(0, Date.now() - lastPoint.timestamp);
    segmentBreakRef.current = true;

    // Recompute distance from saved points
    const dist = computeDistance(data.points);
    distanceRef.current = dist;

    // Use smoothed elevation computation (matches saved ride stats)
    const elev = computeElevation(data.points);
    elevationRef.current = createLiveElevationAccumulator(elev);

    // The host's copy of the old recording, if any, is gone (or this would
    // have been adopted on load); the continued ride is a new recording.
    const recordingId = crypto.randomUUID();
    recordingIdRef.current = recordingId;
    // Still the same ride: a save of it that committed before the page
    // heard back is replaced, not repeated.
    rideIdRef.current = data.rideId ?? crypto.randomUUID();

    setLiveDistance(dist);
    setLiveElevationGain(elev.gain);
    setHasRecovery(false);
    setIsRecording(true);
    setIsPaused(false);

    // Preserve in-progress data until GPS confirms working — if GPS fails
    // immediately, cleanup won't wipe the saved ride so the user can still
    // fall back to "Save it".
    preserveProgressRef.current = true;

    // Draw existing track on map in a single batch
    drawTrack();

    startGpsWatchAndTimers();

    // Saved under the new id before the host records anything for it. A
    // reload before the first periodic save would otherwise adopt the
    // host's recording as a different ride, without the points from before
    // Continue, and its next save would replace them.
    startHostRecording(
      recordingId,
      Date.now(),
      checkpoint().catch(() => {}),
    );
  }, [
    isRecording,
    isRestored,
    checkpoint,
    drawTrack,
    resetRideState,
    startGpsWatchAndTimers,
    startHostRecording,
  ]);

  const dismissRecovery = useCallback(() => {
    void clearInProgress();
    setHasRecovery(false);
  }, []);

  // Keep the checkpoint on unmount, but invalidate queued GPS callbacks. A
  // host recording carries on: the next page adopts it.
  useEffect(() => {
    return () => {
      releaseGpsWatchAndTimers();
      stopWaitingForMapRef.current?.();
    };
  }, [releaseGpsWatchAndTimers]);

  return {
    isRecording,
    isPaused,
    hasRecovery,
    isRestored,
    elapsedTime,
    liveDistance,
    liveElevationGain,
    startRecording,
    pauseRecording,
    resumeRecording,
    stopRecording,
    recoverRide,
    continueRide,
    dismissRecovery,
  };
}

/** When the checkpoint the ride is rebuilt from was saved: manual pauses
 *  that ended by then are already in its paused time. A checkpoint from
 *  before `savedAt` was kept is taken as saved at its last point. */
function pausesCountedThrough(
  saved: InProgressRide | null,
  isSameRide: boolean,
): number {
  if (!isSameRide || !saved) return -Infinity;
  return saved.savedAt ?? saved.points.at(-1)?.timestamp ?? -Infinity;
}
