'use client';

import { useState, useRef, useCallback, useEffect, useId, memo } from 'react';
import { MAP_EVENTS, dispatchMapEvent } from '@/events';
import {
  useMapSelection,
  useMapSelectionStore,
} from '@/components/map-selection';
import {
  getLayout,
  isMobileViewport,
  setRidesPanelOpen,
  setSidebarOpen,
  toggleRidesPanel,
  useLayout,
} from '@/hooks/useLayout';
import { useOutsideTap } from '@/hooks/useOutsideTap';
import { useIsPhone } from '@/hooks/useIsPhone';
import { BottomSheet, type SheetSnap } from '@/components/sheet/BottomSheet';
import { useBackDismiss } from '@/components/sheet/sheet-history';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import {
  faTimes,
  faStopwatch,
  faPause,
  faPlay,
  faFlagCheckered,
} from '@fortawesome/free-solid-svg-icons';
import { TOGGLE_BTN_CLASS, TOGGLE_ICON_CLASS } from './styles';
import { cn } from '@/lib/utils';
import { useRideRecording } from '@/hooks';
import { useGpxImport } from '@/hooks/useGpxImport';
import { takeLaunchAction } from '@/utils/launch-action';
import { formatElapsed, formatDistance, formatElevation } from '@/utils/format';
import { RideHistory } from './sidebar/RideHistory';

const PulseDot = memo(function PulseDot() {
  return (
    <div className="w-2 h-2 rounded-full bg-red-500 animate-pulse-dot shrink-0 self-center mt-px" />
  );
});

export function RidesPanel() {
  const { ridesPanelOpen: isOpen, sidebarOpen } = useLayout();
  const isPhone = useIsPhone();
  // How far the phone sheet is open; it opens at half.
  const [sheetSnap, setSheetSnap] = useState<SheetSnap>('half');
  const panelId = useId();
  const selection = useMapSelection();
  const { selectRide, select, get, showSavedRide } = useMapSelectionStore();
  const panelRef = useRef<HTMLDivElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const rideActionPendingRef = useRef(false);
  const [isRideActionPending, setIsRideActionPending] = useState(false);

  // Recovery can await storage and terrain requests. Serialize all recovery
  // and recording actions so another tap cannot start over while it settles.
  const runRideAction = useCallback(async (action: () => Promise<void>) => {
    if (rideActionPendingRef.current) return;
    rideActionPendingRef.current = true;
    setIsRideActionPending(true);
    try {
      await action();
    } finally {
      rideActionPendingRef.current = false;
      setIsRideActionPending(false);
    }
  }, []);

  // Recording feedback goes through the map's toast host rather than a toast
  // of our own: while recording from the HUD this panel is closed (translated
  // off-screen), so anything rendered inside it — including a GPS failure —
  // was invisible exactly when it mattered.
  const notify = useCallback((message: string) => {
    dispatchMapEvent(MAP_EVENTS.TOAST, { message });
  }, []);

  const {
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
  } = useRideRecording(notify);

  const toggle = toggleRidesPanel;

  const handleRecoverRide = useCallback(
    () =>
      runRideAction(async () => {
        const ride = await recoverRide();
        if (ride) {
          notify('Ride recovered!');
          void selectRide(ride.id);
        }
      }),
    [recoverRide, notify, runRideAction, selectRide],
  );

  const handleContinueRide = useCallback(
    () =>
      runRideAction(async () => {
        await continueRide();
        notify('Ride resumed — keep going!');
      }),
    [continueRide, notify, runRideAction],
  );

  // On a phone the panel overlays the map; a tap on the map dismisses it.
  const closeOnMobile = useCallback(() => {
    if (isMobileViewport()) setRidesPanelOpen(false);
  }, []);
  useOutsideTap(
    [panelRef, toggleRef],
    () => getLayout().ridesPanelOpen,
    closeOnMobile,
  );

  // The back button closes the phone sheet.
  useBackDismiss('rides-panel', isPhone && isOpen, () =>
    setRidesPanelOpen(false),
  );

  const handleSheetSnap = useCallback((snap: SheetSnap | 'closed') => {
    if (snap === 'closed') {
      setRidesPanelOpen(false);
      return;
    }
    setSheetSnap(snap);
    setRidesPanelOpen(true);
  }, []);

  // Each time the sheet opens it starts at half.
  const [wasOpen, setWasOpen] = useState(isOpen);
  if (wasOpen !== isOpen) {
    setWasOpen(isOpen);
    if (isOpen) setSheetSnap('half');
  }

  const handleRideSelect = useCallback(
    (rideId: string) => {
      if (isRecording) return;
      void selectRide(rideId);
      closeOnMobile();
    },
    [closeOnMobile, isRecording, selectRide],
  );

  // The recorder reports the outcome (saved / too short / save failed) through
  // `notify` itself, so only the follow-up selection lives here.
  const handleRecordClick = useCallback(
    () =>
      runRideAction(async () => {
        if (isRecording) {
          const ride = await stopRecording();
          if (ride) {
            void selectRide(ride.id);
          }
        } else {
          // A new recording checkpoints into the same slot the unfinished ride
          // is waiting in, and finishing it clears that slot. Save the
          // unfinished ride first so starting over can't silently discard it.
          if (hasRecovery) {
            try {
              const recovered = await recoverRide();
              if (recovered) notify('Unfinished ride saved');
            } catch (error) {
              console.error('Failed to save unfinished ride:', error);
              notify('Save or discard the unfinished ride before recording');
              return;
            }
          }
          startRecording();
        }
      }),
    [
      isRecording,
      hasRecovery,
      stopRecording,
      startRecording,
      recoverRide,
      notify,
      runRideAction,
      selectRide,
    ],
  );

  // The "Record a ride" home-screen shortcut takes the Record button's own
  // path once the recorder knows whether a ride is already open: one the app
  // kept recording is adopted, not started over.
  useEffect(() => {
    if (!isRestored || !takeLaunchAction('record')) return;
    // The recording shows on the map, which the sidebar covers on a phone.
    if (isMobileViewport()) setSidebarOpen(false);
    if (!isRecording) void handleRecordClick();
  }, [handleRecordClick, isRecording, isRestored]);

  useGpxImport(isRecording);

  const title = (
    <h2 className="m-0 text-base font-semibold text-gray-700">My Rides</h2>
  );

  const history = (
    <>
      {hasRecovery && !isRecording && (
        <div className="mb-3 p-3 bg-amber-50 border border-amber-200 rounded-lg text-sm">
          <p className="font-medium text-amber-800 mb-2">
            Unfinished ride found
          </p>
          <div className="flex gap-2">
            <button
              type="button"
              className="flex-1 px-3 py-1.5 bg-green-500 text-white rounded text-xs font-medium hover:bg-green-600"
              onClick={handleContinueRide}
              disabled={isRideActionPending}
            >
              Continue
            </button>
            <button
              type="button"
              className="flex-1 px-3 py-1.5 bg-amber-500 text-white rounded text-xs font-medium hover:bg-amber-600"
              onClick={handleRecoverRide}
              disabled={isRideActionPending}
            >
              Save it
            </button>
            <button
              type="button"
              className="flex-1 px-3 py-1.5 bg-white border border-gray-200 rounded text-xs font-medium text-gray-600 hover:bg-gray-50"
              onClick={dismissRecovery}
              disabled={isRideActionPending}
            >
              Discard
            </button>
          </div>
        </div>
      )}
      <RideHistory
        selectedRide={selection?.kind === 'ride' ? selection.ride : null}
        isSelectedRideImported={
          selection?.kind === 'ride' && Boolean(selection.isImported)
        }
        onImportedRideSaved={showSavedRide}
        pendingRideId={
          selection?.kind === 'ride' && !selection.ride
            ? selection.rideId
            : undefined
        }
        onRideDeselect={() => {
          if (get() === selection) select(null);
        }}
        onRideSelect={handleRideSelect}
        isRecording={isRecording}
      />
    </>
  );

  const controls = isRecording ? (
    <div className="flex flex-col gap-2.5">
      <div className="flex justify-between text-center">
        <RecordingStat value={formatElapsed(elapsedTime)} label="Time" />
        <RecordingStat value={formatDistance(liveDistance)} label="Distance" />
        <RecordingStat
          value={formatElevation(liveElevationGain)}
          label="Climbing"
        />
      </div>
      <div className="flex gap-2">
        <button
          type="button"
          className="flex-1 p-2.5 rounded-lg text-sm font-semibold cursor-pointer border-none transition-colors bg-gray-100 text-gray-700 hover:bg-gray-200"
          onClick={isPaused ? resumeRecording : pauseRecording}
        >
          {isPaused ? 'Resume' : 'Pause'}
        </button>
        <button
          type="button"
          className="flex-1 p-2.5 rounded-lg text-sm font-semibold cursor-pointer border-none transition-colors bg-red-500 text-white hover:bg-red-600"
          onClick={handleRecordClick}
          disabled={isRideActionPending}
        >
          Finish
        </button>
      </div>
      <p className="text-[11px] text-gray-400 text-center mt-1 leading-tight">
        Keep your phone on to track GPS. The screen will stay on.
      </p>
    </div>
  ) : (
    <button
      type="button"
      className="w-full flex items-center gap-2 py-5 px-3.5 border border-gray-200 rounded-lg bg-white cursor-pointer text-[15px] font-medium text-gray-700 transition-colors hover:bg-gray-50"
      onClick={handleRecordClick}
      // Until the recorder has checked for an unfinished ride: one it finds
      // would otherwise lose its checkpoint to the new ride's.
      disabled={isRideActionPending || !isRestored}
    >
      <div className="w-3 h-3 rounded-full bg-red-500 shrink-0" />
      <span>Record a Ride</span>
    </button>
  );

  return (
    <>
      {/* Toggle button */}
      <div
        className={cn(
          'fixed right-[calc(1rem+var(--safe-right))] top-[calc(1.25rem+var(--safe-top))]',
          sidebarOpen ? 'z-900' : 'z-960',
          isRecording && !isOpen && 'animate-recording-pulse rounded-full',
        )}
      >
        <button
          ref={toggleRef}
          onClick={toggle}
          className={cn(
            TOGGLE_BTN_CLASS,
            isRecording && '[&_svg]:text-red-500',
          )}
          type="button"
          aria-label={isOpen ? 'Close rides panel' : 'Open rides panel'}
          aria-expanded={isOpen}
          aria-controls={panelId}
        >
          <FontAwesomeIcon
            icon={isOpen ? faTimes : faStopwatch}
            className={TOGGLE_ICON_CLASS}
          />
        </button>
      </div>

      {/* Floating recording HUD — visible when recording with panel closed */}
      {isRecording && !isOpen && (
        <div className="fixed top-[calc(22px+var(--safe-top))] left-1/2 -translate-x-1/2 z-800 bg-white rounded-xl shadow-lg h-10 px-3 flex items-center gap-2.5 text-sm max-md:top-[calc(76px+var(--safe-top))] max-md:left-[calc(0.5rem+var(--safe-left))] max-md:right-[calc(0.5rem+var(--safe-right))] max-md:translate-x-0">
          <PulseDot />
          <span className="font-bold tabular-nums text-gray-700">
            {formatElapsed(elapsedTime)}
          </span>
          <span className="tabular-nums text-gray-500">
            {formatDistance(liveDistance)}
          </span>
          <span className="tabular-nums text-gray-500">
            {formatElevation(liveElevationGain)}
          </span>
          <div className="flex gap-1.5 ml-auto">
            <button
              type="button"
              className="w-8 h-8 rounded-full bg-gray-100 text-gray-600 flex items-center justify-center cursor-pointer border-none hover:bg-gray-200 text-xs"
              onClick={isPaused ? resumeRecording : pauseRecording}
              aria-label={isPaused ? 'Resume' : 'Pause'}
            >
              <FontAwesomeIcon icon={isPaused ? faPlay : faPause} />
            </button>
            <button
              type="button"
              className="w-8 h-8 rounded-full bg-red-500 text-white flex items-center justify-center cursor-pointer border-none hover:bg-red-600 text-xs"
              onClick={handleRecordClick}
              disabled={isRideActionPending}
              aria-label="Finish ride"
            >
              <FontAwesomeIcon icon={faFlagCheckered} />
            </button>
          </div>
        </div>
      )}

      {isPhone ? (
        <div ref={panelRef} className="contents">
          <BottomSheet
            id={panelId}
            label="My rides"
            isOpen={isOpen}
            snap={sheetSnap}
            snapPoints={RIDES_SNAPS}
            onSnap={handleSheetSnap}
            isDismissible
            className="bg-white"
            returnFocusRef={toggleRef}
            header={
              /* The controls lead on a phone: the peek is a record button. */
              <>
                <div className="px-4 pb-2">{title}</div>
                <div className="px-4 pb-3 border-b border-gray-200">
                  {controls}
                </div>
              </>
            }
          >
            <div className="px-4 py-3">{history}</div>
          </BottomSheet>
        </div>
      ) : (
        <div
          id={panelId}
          ref={panelRef}
          inert={!isOpen}
          className={cn(
            'fixed top-0 right-0 h-full w-[calc(280px+var(--safe-right))] pr-[var(--safe-right)] bg-white shadow-[-2px_0_5px_rgba(0,0,0,0.1)] z-950 overflow-hidden transition-transform duration-300 ease-in-out flex flex-col',
            'max-md:w-full max-md:max-w-[calc(320px+var(--safe-right))]',
            isOpen ? 'translate-x-0' : 'translate-x-full pointer-events-none',
          )}
        >
          <div className="px-4 pb-2 border-b border-gray-200 pt-[calc(1rem+var(--safe-top))]">
            {title}
          </div>

          <div className="relative flex-1 overflow-y-auto px-4 py-3">
            {history}
          </div>

          {/* Recording controls */}
          <div className="px-4 pt-3 pb-[calc(0.75rem+var(--safe-bottom))] border-t border-gray-200">
            {controls}
          </div>
        </div>
      )}
    </>
  );
}

function RecordingStat({ value, label }: { value: string; label: string }) {
  return (
    <div className="flex flex-col flex-1">
      <span className="text-base font-bold tabular-nums text-gray-700">
        {value}
      </span>
      <span className="text-[11px] text-gray-500 mt-px">{label}</span>
    </div>
  );
}

const RIDES_SNAPS: readonly SheetSnap[] = ['peek', 'half', 'full'];
