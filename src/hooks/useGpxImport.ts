'use client';

import { useEffect, useRef } from 'react';
import { useMapSelectionStore } from '@/components/map-selection';
import { MAP_EVENTS, dispatchMapEvent } from '@/events';
import { usePlatform } from '@/platform/context';
import type { ImportedFile } from '@/platform/types';
import { rideFromImportedFile } from '@/utils/gpx-import';
import {
  isMobileViewport,
  setRidesPanelOpen,
  setSidebarOpen,
} from './useLayout';

/**
 * Shows a GPX the rider opened with the app, or shared to it, as an unsaved
 * ride: the line on the map, its stats in My Rides and its climb in the
 * elevation pane. "Save to My Rides" keeps it (RideDetail).
 *
 * Mounted once, beside the recorder: while a ride is recording the map is
 * showing it, so a file that arrives then is turned away with a toast.
 */
export function useGpxImport(isRecording: boolean): void {
  const { fileImport } = usePlatform();
  const { showImportedRide } = useMapSelectionStore();
  const isRecordingRef = useRef(isRecording);
  isRecordingRef.current = isRecording;

  useEffect(() => {
    // Files are opened one at a time, in the order they arrived.
    let queue = Promise.resolve();
    let isActive = true;
    const open = async (file: ImportedFile) => {
      if (isRecordingRef.current) {
        notify(`Finish your ride to open “${file.name}”`);
        return;
      }
      const result = await rideFromImportedFile(file);
      if (!isActive) return;
      if (!result.ok) {
        notify(result.message);
        return;
      }
      if (isRecordingRef.current) {
        notify(`Finish your ride to open “${file.name}”`);
        return;
      }
      showImportedRide(result.ride);
      // A phone's panel would cover the track, so it stays closed there and
      // the elevation pane shows instead.
      if (isMobileViewport()) {
        setSidebarOpen(false);
        notify(`Showing “${result.ride.name}”. Save it from My Rides.`);
      } else {
        setRidesPanelOpen(true);
        if (result.wasThinned) notify('Long track: showing a simplified line');
      }
    };
    const stop = fileImport.onFile((file) => {
      queue = queue
        .then(() => open(file))
        .catch((error: unknown) => {
          console.error('Failed to open an imported file:', error);
        });
    });
    return () => {
      isActive = false;
      stop();
    };
  }, [fileImport, showImportedRide]);
}

function notify(message: string): void {
  dispatchMapEvent(MAP_EVENTS.TOAST, { message });
}
