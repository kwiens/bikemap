'use client';

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type RefObject,
} from 'react';
import type mapboxgl from 'mapbox-gl';
import {
  createLocationMarker,
  updateAccuracyCircle,
} from '@/components/MapMarkers';
import { mapConfig } from '@/config/map.config';
import { MAP_EVENTS, dispatchMapEvent } from '@/events';
import { usePlatform } from '@/platform/context';
import type { PositionFix, Unsubscribe } from '@/platform/types';
import { HeadingSmoother, type GpsReading } from '@/utils/compass';
import { prefersReducedMotion } from '@/utils/reduced-motion';
import { getSheetInset, onSheetInsetChange } from '@/utils/sheet-inset';

// jumpTo (no animation) so the map is never mid-flight, which would block
// route-layer tap events.
const RECENTER_INTERVAL_MS = 1_000;
// Bearing changes smaller than this are jitter, not a turn.
const MIN_BEARING_CHANGE_DEG = 1;
// A cached, coarse fix paints the dot on tap instead of waiting for the live
// watch (maximumAge 0) to acquire a fresh high-accuracy fix on an iOS cold
// start.
const COLD_START_FIX = {
  highAccuracy: false,
  maximumAgeMs: 60_000,
  timeoutMs: 5_000,
};
// A sheet that settles at a new height while following re-centres the rider
// after this delay, once the map has had its chance to re-fit a selection
// for the same settle (Map.tsx, on the next frame) and take the camera.
const SHEET_RECENTER_DELAY_MS = 100;
const SHEET_RECENTER_MS = 300;

interface UseLocationTrackingOptions {
  map: RefObject<mapboxgl.Map | null>;
  /**
   * Timestamp until which auto-recentering is suppressed. Owned by the map,
   * which extends it after its own fly-tos and after user gestures.
   */
  pauseRecenterUntil: RefObject<number>;
}

export interface LocationTracking {
  /** The map follows the rider's position. */
  isTracking: boolean;
  /** The map also rotates to the rider's heading. Implies isTracking. */
  isCompassMode: boolean;
  setTracking: (on: boolean) => void;
  /** The locate button: off → tracking → compass → off. */
  cycleMode: () => Promise<void>;
  /** Mapbox's north-arrow button resets the bearing; leave compass mode too. */
  exitCompassMode: () => void;
  /** Re-fit the accuracy circle after the map zooms. */
  syncAccuracyCircle: () => void;
}

/**
 * The rider's location on the map: the blue dot and its accuracy circle, the
 * follow-me recentering, and compass (heading-up) mode.
 *
 * Positions come from the platform's shared watch, which the ride recorder
 * also subscribes to, so recording and tracking never run two GPS watches.
 * The watch is started on the first explicit opt-in (locate button, or a
 * recording) — never on map load. Once started it stays on for the life of
 * the map even with following switched off, so a rider can turn following
 * off, pan around, and still see where they are.
 */
export function useLocationTracking({
  map,
  pauseRecenterUntil,
}: UseLocationTrackingOptions): LocationTracking {
  const { positions, heading } = usePlatform();
  const [isTracking, setIsTracking] = useState(false);
  const [isCompassMode, setIsCompassMode] = useState(false);

  const marker = useRef<mapboxgl.Marker | null>(null);
  const accuracy = useRef(0);
  const stopPositions = useRef<Unsubscribe | null>(null);
  const recenterTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  // Set when tracking is enabled before any fix exists: the next fix flies
  // the map there (iOS cold start otherwise leaves the map where it was).
  const flyToNextFix = useRef(false);
  // Invalidate pending device requests when their tracking session ends.
  const coldStartRequest = useRef(0);
  const compassRequest = useRef(0);
  const stopHeading = useRef<Unsubscribe | null>(null);
  const compassHeading = useRef<number | null>(null);
  // Course over ground from the last moving fix: at speed it beats the
  // magnetometer, which bike frames and cars pull around.
  const gpsHeading = useRef<GpsReading | null>(null);

  const syncAccuracyCircle = useCallback(() => {
    if (!map.current || !marker.current || accuracy.current <= 0) return;
    updateAccuracyCircle(
      marker.current,
      accuracy.current,
      map.current.getZoom(),
    );
  }, [map]);

  // Paint a fix: create or move the dot, size the circle, tell listeners.
  const paintFix = useCallback(
    (fix: PositionFix) => {
      const currentMap = map.current;
      if (!currentMap) return;
      if (marker.current) {
        marker.current.setLngLat({ lng: fix.lng, lat: fix.lat });
      } else {
        marker.current = createLocationMarker(fix.lng, fix.lat);
        marker.current.addTo(currentMap);
      }
      accuracy.current = fix.accuracy;
      updateAccuracyCircle(marker.current, fix.accuracy, currentMap.getZoom());

      if (flyToNextFix.current) {
        flyToNextFix.current = false;
        currentMap.flyTo({
          center: [fix.lng, fix.lat],
          ...sheetPadding(),
          essential: true,
          duration: 1000,
        });
      }

      dispatchMapEvent(MAP_EVENTS.LOCATION_UPDATE, {
        lng: fix.lng,
        lat: fix.lat,
      });
    },
    [map],
  );

  const stopCompass = useCallback(() => {
    compassRequest.current += 1;
    stopHeading.current?.();
    stopHeading.current = null;
    compassHeading.current = null;
    setIsCompassMode(false);
  }, []);

  const ensureWatching = useCallback(() => {
    if (stopPositions.current) return true;
    let hasFailed = false;
    const unsubscribe = positions.subscribe(
      (fix) => {
        gpsHeading.current =
          fix.speed !== null && fix.heading !== null && fix.speed > 0
            ? { heading: fix.heading, speed: fix.speed }
            : null;
        paintFix(fix);
      },
      (error, isFatal) => {
        // Timeouts are routine indoors and under tree cover; keep the dot and
        // wait.
        if (error.code === 'timeout') return;
        if (!isFatal) {
          // Signal lost after a fix (a tunnel, an iOS hiccup): the watch
          // carries on, so keep following and let the next fix bring the dot
          // back. A stale dot would claim a position we no longer know.
          marker.current?.remove();
          marker.current = null;
          return;
        }
        // A lost permission or no provider ends tracking, and this
        // subscription, so the next tap on the locate button (or the next
        // recording) starts the hardware again.
        hasFailed = true;
        coldStartRequest.current += 1;
        flyToNextFix.current = false;
        gpsHeading.current = null;
        setIsTracking(false);
        stopCompass();
        if (recenterTimer.current) {
          clearInterval(recenterTimer.current);
          recenterTimer.current = null;
        }
        marker.current?.remove();
        marker.current = null;
        stopPositions.current?.();
        stopPositions.current = null;
      },
    );
    // The error callback can run before subscribe returns its handle.
    if (hasFailed) {
      unsubscribe();
      return false;
    }
    stopPositions.current = unsubscribe;
    return true;
  }, [positions, paintFix, stopCompass]);

  const startCompass = useCallback(() => {
    const smoother = new HeadingSmoother();
    stopHeading.current = heading.watchHeading((raw) => {
      const smoothed = smoother.update(raw, gpsHeading.current);
      if (smoothed === null) return;
      const previous = compassHeading.current;
      if (previous !== null) {
        let diff = Math.abs(smoothed - previous);
        if (diff > 180) diff = 360 - diff;
        if (diff < MIN_BEARING_CHANGE_DEG) return;
      }
      compassHeading.current = smoothed;
      // Above a phone sheet the rider is not at the centre of the screen, so
      // turn the map around the rider rather than swing them around it.
      const around =
        getSheetInset() > 0 ? marker.current?.getLngLat() : undefined;
      map.current?.easeTo({
        bearing: smoothed,
        ...(around && { around }),
        duration: 50,
        easing: (t) => t,
      });
    });
    setIsCompassMode(true);
  }, [heading, map]);

  const setTracking = useCallback(
    (on: boolean) => {
      setIsTracking(on);
      if (on) {
        if (!ensureWatching()) return;
        const currentMap = map.current;
        if (currentMap && marker.current) {
          const { lng, lat } = marker.current.getLngLat();
          currentMap.flyTo({
            center: [lng, lat],
            ...sheetPadding(),
            essential: true,
            duration: 1000,
          });
        } else if (currentMap) {
          flyToNextFix.current = true;
          const request = ++coldStartRequest.current;
          positions
            .requestFix(COLD_START_FIX)
            .then((fix) => {
              // The live watch may have painted first.
              if (request === coldStartRequest.current && !marker.current) {
                paintFix(fix);
              }
            })
            .catch(() => {});
        }

        // Clear any prior interval so re-enabling can't leak a duplicate.
        if (recenterTimer.current) clearInterval(recenterTimer.current);
        recenterTimer.current = setInterval(() => {
          const liveMap = map.current;
          if (!liveMap || !marker.current) return;
          // Don't fight a pinch-zoom or drag in progress (#57), and respect
          // the cooldown after a fly-to or gesture.
          if (liveMap.isMoving() || liveMap.isZooming()) return;
          if (Date.now() < pauseRecenterUntil.current) return;
          const { lng, lat } = marker.current.getLngLat();
          const camera: mapboxgl.CameraOptions = {
            center: [lng, lat],
            ...sheetPadding(),
          };
          if (compassHeading.current !== null) {
            camera.bearing = compassHeading.current;
          }
          liveMap.jumpTo(camera);
        }, RECENTER_INTERVAL_MS);
      } else {
        coldStartRequest.current += 1;
        if (recenterTimer.current) {
          clearInterval(recenterTimer.current);
          recenterTimer.current = null;
        }
        flyToNextFix.current = false;
        stopCompass();
        map.current?.easeTo({
          bearing: mapConfig.defaultView.bearing,
          duration: 500,
        });
      }
    },
    [map, pauseRecenterUntil, positions, paintFix, ensureWatching, stopCompass],
  );

  // Mirrors for cycleMode, which must read the current mode without being
  // recreated (the map's init effect wires it up once).
  const isTrackingRef = useRef(false);
  isTrackingRef.current = isTracking;
  const isCompassModeRef = useRef(false);
  isCompassModeRef.current = isCompassMode;

  // The permission request stays in this call chain (not a nested async) so
  // it remains inside the user-gesture context Safari requires.
  const cycleMode = useCallback(async () => {
    if (!isTrackingRef.current) {
      setTracking(true);
    } else if (!isCompassModeRef.current) {
      const request = ++compassRequest.current;
      const isAllowed = await heading.requestPermission();
      if (request !== compassRequest.current) return;
      if (!isAllowed) {
        setTracking(false);
        return;
      }
      startCompass();
    } else {
      setTracking(false);
    }
  }, [heading, setTracking, startCompass]);

  // Follow a phone sheet that settles at a new height: ease the rider back
  // to the middle of what is still visible, unless something else has the
  // camera (a gesture, a selection fit, a fly-to).
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const recenter = () => {
      timer = null;
      const liveMap = map.current;
      if (!isTrackingRef.current || !liveMap || !marker.current) return;
      if (liveMap.isMoving() || Date.now() < pauseRecenterUntil.current) {
        return;
      }
      const { lng, lat } = marker.current.getLngLat();
      liveMap.easeTo({
        center: [lng, lat],
        ...(compassHeading.current !== null && {
          bearing: compassHeading.current,
        }),
        padding: { top: 0, right: 0, left: 0, bottom: getSheetInset() },
        retainPadding: false,
        duration: prefersReducedMotion() ? 0 : SHEET_RECENTER_MS,
      });
    };
    const unsubscribe = onSheetInsetChange(() => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(recenter, SHEET_RECENTER_DELAY_MS);
    });
    return () => {
      unsubscribe();
      if (timer) clearTimeout(timer);
    };
  }, [map, pauseRecenterUntil]);

  // Teardown with the map.
  useEffect(() => {
    return () => {
      coldStartRequest.current += 1;
      compassRequest.current += 1;
      flyToNextFix.current = false;
      stopPositions.current?.();
      stopPositions.current = null;
      if (recenterTimer.current) clearInterval(recenterTimer.current);
      recenterTimer.current = null;
      stopHeading.current?.();
      stopHeading.current = null;
      compassHeading.current = null;
      gpsHeading.current = null;
      marker.current?.remove();
      marker.current = null;
    };
  }, []);

  return {
    isTracking,
    isCompassMode,
    setTracking,
    cycleMode,
    exitCompassMode: stopCompass,
    syncAccuracyCircle,
  };
}

/**
 * Camera padding that centres the rider in the part of the map a phone
 * bottom sheet leaves visible. Not retained as the map's padding: the sheet
 * moves on its own, and a retained padding would go stale. No sheet (a wider
 * viewport) adds nothing, so those camera calls are unchanged.
 */
function sheetPadding(): Pick<
  mapboxgl.CameraOptions,
  'padding' | 'retainPadding'
> {
  const insetPx = getSheetInset();
  if (insetPx <= 0) return {};
  return {
    padding: { top: 0, right: 0, left: 0, bottom: insetPx },
    retainPadding: false,
  };
}
