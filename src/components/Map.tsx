'use client';

import { useEffect, useRef, useState, memo, useCallback, useMemo } from 'react';
import dynamic from 'next/dynamic';
import mapboxgl from 'mapbox-gl';
import type { FeatureCollection } from 'geojson';
import { MapLegendProvider } from '@/components/MapLegend';
import {
  useMapSelectionStore,
  type MapSelection,
} from '@/components/map-selection';
import { OSM_TRAILS_HIT_LAYER_ID } from '@/data/osm-trails';
import { EmbedAttribution } from '@/components/EmbedAttribution';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faTriangleExclamation } from '@fortawesome/free-solid-svg-icons';
import { useEmbed } from '@/components/EmbedContext';

import {
  bikeResources,
  hiddenStyleLayerIds,
  bikeNetworkUrl,
  bikeRoutesUrl,
  inlineBikeRouteIds,
} from '@/data/geo_data';
import type { MapFeature } from '@/data/map-features';
import { getBikeRoutes } from '@/data/route-source';
import { inactiveStyleRouteLayerIds } from '@/data/mapbox-style';
import { getMountainBikeTrails } from '@/data/trail-source';
import {
  createAttractionMarker,
  createBikeResourceMarker,
  createBikeRentalMarker,
  createHighlightMarker,
  ensureFontAwesomeLoaded,
  MarkerManager,
} from '@/components/MapMarkers';
import { ElevationProfile } from '@/components/sidebar/ElevationProfile';
import { cn } from '@/lib/utils';
import { useToast, useMapResize, useKeepAwake } from '@/hooks';
import { useLocationTracking } from '@/hooks/useLocationTracking';
import {
  attachRouteArrows,
  type RouteArrowOverlay,
} from '@/utils/route-arrows';
import { fetchBikeRentalLocations } from '@/data/gbfs';
import {
  geocodeAddress,
  updateRouteOpacity,
  flyToBounds,
  boundsPadding,
  findLocationInArray,
  calculateTrailBounds,
  initTrailBoundsFromDefaults,
  initRouteBoundsFromDefaults,
  getAreaBounds,
  updateMtnBikeOpacity,
  highlightMtnBikeArea,
  initMtnBikeColors,
  initMtnBikeLayers,
  ensureMtnBikeSource,
  ensureOsmTrailsSource,
  setOsmTrailsVisible,
  ensureBikeNetworkSource,
  setBikeNetworkVisible,
  ensureInlineRoutes,
  routeLabelLayerId,
  loadOptimizedMapStyle,
  isOfflineMapStyle,
  isShowingOfflineStyle,
  refreshMapContent,
  restoreMapStyle,
  waitForMapLoad,
  queryNearbyLineFeatures,
  registerPointerCursor,
  osmTrailAtPoint,
  clearOsmTrailHighlight,
  highlightOsmTrail,
  hideStyleLayers,
  hideStrayStyleLayers,
  BIKE_ROUTE_LAYER_ID,
  BIKE_ROUTE_SOURCE_ID,
  TRAIL_LAYERS,
  trailNameForOsmId,
  addRideLayer,
  updateRideLayer,
  removeRideLayer,
  detectTrailAtPoint,
  toLngLatBounds,
} from '@/utils/map';
import { splitRideSegments, type RecordedRide } from '@/data/ride';
import { activeCityId, mapConfig } from '@/config/map.config';
import { slugForTrail } from '@/data/mountain-bike-trails';
import {
  getOldestSavedContentMs,
  saveOfflineCopies,
  shouldRefreshMapContent,
} from '@/utils/offline-copies';
import {
  MAP_EVENTS,
  type MapEventDetails,
  type RideRecordingUpdateDetail,
  dispatchMapEvent,
  onMapEvent,
} from '@/events';
import { useMapEvent } from '@/hooks/useMapEvent';
import { clearMapReady, onMapReady, setMapReady } from '@/utils/map-ready';
import { prefersReducedMotion } from '@/utils/reduced-motion';
import { getSheetInset, onSheetInsetChange } from '@/utils/sheet-inset';
import { takeLaunchAction } from '@/utils/launch-action';
import { isMobileViewport, setSidebarOpen } from '@/hooks/useLayout';
import { announcePageReady } from '@/platform/native/page-ready';
import { fetchRouteCollection, runtimeRouteIds } from '@/utils/route-source';
import {
  basemapRecoveryStep,
  basemapRetryDelayMs,
} from '@/utils/basemap-recovery';

// Ride recording is unreachable in embed mode, and its subtree (history, GPX,
// ride stats and storage) is a sizeable chunk to make a partner's page
// download. Loading it lazily keeps it out of the /embed request entirely.
const RidesPanel = dynamic(
  () => import('@/components/RidesPanel').then((m) => m.RidesPanel),
  { ssr: false },
);

// Recenter pause durations: how long to suppress auto-centering after
// programmatic fly-to animations vs user gestures (drag, zoom, scroll).
const PAUSE_FLY_MS = 5000;
/** A re-fit that follows a settling sheet, a little longer than its settle. */
const SHEET_REFIT_MS = 600;
const PAUSE_GESTURE_MS = 10000;

// Initialize Mapbox access token from config
mapboxgl.accessToken = mapConfig.provider.accessToken;

// NEXT_PUBLIC_* values are inlined at build time, so a deployment built before
// the variable was set stays broken until it is rebuilt — no amount of fixing
// the dashboard changes an existing build.
const hasMapboxToken = Boolean(mapConfig.provider.accessToken);

if (!hasMapboxToken) {
  console.warn(
    'NEXT_PUBLIC_MAPBOX_TOKEN is not set — the map will fail to load. ' +
      'Copy .env.example to .env.local and add a Mapbox token. ' +
      'On a deployment, set it for this environment and then redeploy: the ' +
      'token is baked in at build time, so an existing build keeps failing.',
  );
}

// MapboxMap component - isolated from UI state changes
const MapboxMap = memo(function MapboxMap({
  attractions,
}: {
  attractions: MapFeature[];
}) {
  const { isEmbed, options: embedOptions } = useEmbed();
  const selectionStore = useMapSelectionStore();
  const isMtbEmbed = isEmbed && embedOptions.mode === 'mtb';
  const bikeRoutes = useMemo(
    () => (isMtbEmbed ? [] : getBikeRoutes()),
    [isMtbEmbed],
  );
  // Embed mode is fixed for the lifetime of the tree, but the init effect runs
  // once on mount and must not list it as a dependency.
  const isEmbedRef = useRef(isEmbed);
  isEmbedRef.current = isEmbed;
  const mapContainer = useRef<HTMLDivElement>(null);
  const map = useRef<mapboxgl.Map | null>(null);
  const routeArrows = useRef<RouteArrowOverlay | null>(null);

  const [recordingActive, setRecordingActive] = useState(false);
  // Set when init throws or the style errors — a token can be present but
  // revoked, which `hasMapboxToken` (a build-time constant) cannot detect.
  const [mapFailed, setMapFailed] = useState(false);

  // MapUnavailable is this page's finished first screen; the app's splash
  // screen must not wait out its timeout over it.
  useEffect(() => {
    if (!hasMapboxToken || mapFailed) announcePageReady();
  }, [mapFailed]);

  // Track markers for attractions and bike resources
  const attractionMarkers = useRef<MarkerManager>(new MarkerManager());
  const bikeResourceMarkers = useRef<MarkerManager>(new MarkerManager());
  const bikeRentalMarkers = useRef<MarkerManager>(new MarkerManager());
  // Tracks the latest desired visibility of the rentals layer so a slow GBFS
  // fetch can't re-show markers after the user has toggled the layer back off.
  const bikeRentalsVisibleRef = useRef(false);
  // Tracks all marker-layer visibility so route dimming can be computed from
  // "any marker layer visible" — independent of the order the sidebar
  // dispatches its radio-toggle OFF/ON events.
  const markerLayersVisibleRef = useRef({
    attractions: false,
    bikeResources: false,
    bikeRentals: false,
  });
  // Desired OSM-trails visibility, tracked in a ref so a toggle flipped before
  // the style finishes loading can be replayed once the layers are attached.
  const osmTrailsVisibleRef = useRef(false);
  const bikeNetworkVisibleRef = useRef(false);

  // Trail auto-detection during ride recording
  const autoDetectEnabledRef = useRef(false);
  const lastDetectTimeRef = useRef(0);
  const detectCandidateRef = useRef<string | null>(null);
  const detectConfirmCountRef = useRef(0);
  const isRecordingRef = useRef(false);
  const pauseRecenterUntil = useRef<number>(0);
  // The camera move the map last made for the rider (a selection's fit, or a
  // location picked from a list), until the rider or follow-me moves the
  // camera: while it holds, a phone sheet that settles at a new height redoes
  // it, so what was shown stays in the uncovered part of the map.
  const cameraFitRef = useRef<{
    /** Set when the move showed this selection; it lapses with it. */
    selection?: MapSelection;
    redo: (durationMs: number) => void;
  } | null>(null);

  // Use custom hooks
  const {
    message: toastMessage,
    isFadingOut: toastFadingOut,
    showToast,
  } = useToast();
  useMapResize({ map });
  // The rider's dot, follow-me recentering and compass mode. The init effect
  // below runs once and reaches it through the ref.
  const tracking = useLocationTracking({ map, pauseRecenterUntil });
  const trackingRef = useRef(tracking);
  trackingRef.current = tracking;
  // Keep the screen awake while location tracking or recording is active.
  // Both are needed: a rider can turn tracking off mid-ride and the recording
  // must still hold the lock.
  useKeepAwake(tracking.isTracking || recordingActive);
  // True while a recording is the only reason tracking is on. Cleared the
  // moment the rider touches the locate button themselves, so Finish only
  // switches tracking off when nobody chose it.
  const recordingOwnsTrackingRef = useRef(false);
  const handleLocateTap = () => {
    recordingOwnsTrackingRef.current = false;
    return tracking.cycleMode();
  };

  // The "Trails near me" home-screen shortcut: follow the rider, as the
  // locate button's first tap does, once there is a map to centre. The
  // sidebar opens on the trails list (MapLegend), except on a phone, where
  // it would cover the map the rider asked to see.
  useEffect(() => {
    if (isEmbed) return;
    return onMapReady(() => {
      if (!takeLaunchAction('trails-near-me')) return;
      if (isMobileViewport()) setSidebarOpen(false);
      recordingOwnsTrackingRef.current = false;
      trackingRef.current.setTracking(true);
    });
  }, [isEmbed]);

  const updateRouteSelection = useCallback(
    (
      routeId: string | null,
      opacity: { selected: number; unselected: number },
    ) => {
      if (!map.current) return;
      updateRouteOpacity(map.current, bikeRoutes, routeId, opacity);
      routeArrows.current?.select(routeId, opacity.selected);
    },
    [bikeRoutes],
  );

  // Accumulate the live track across recording updates.
  useEffect(() => {
    const liveSegments: [number, number][][] = [[]];
    let updateSkip = 0;
    const DETECT_INTERVAL_MS = 3000;
    const DETECT_CONFIRM_COUNT = 3; // ~9s before first auto-select
    const DETECT_SWITCH_COUNT = 5; // ~15s before switching or clearing

    const updateHandler = (detail: RideRecordingUpdateDetail) => {
      if (!map.current) return;

      // Batch restore (continueRide) — replace all segments and render once
      if (detail.segments) {
        liveSegments.length = 0;
        liveSegments.push(...detail.segments);
        updateRideLayer(map.current, liveSegments);
        return;
      }

      const { point, segmentStart } = detail;
      if (segmentStart && liveSegments[liveSegments.length - 1].length > 0) {
        liveSegments.push([]);
      }
      liveSegments[liveSegments.length - 1].push(point);
      // Throttle Mapbox setData to every 3rd point
      updateSkip++;
      const pointCount = liveSegments.reduce(
        (count, segment) => count + segment.length,
        0,
      );
      if (pointCount >= 2 && updateSkip >= 3) {
        updateRideLayer(map.current, liveSegments);
        updateSkip = 0;
      }

      // Trail auto-detection (throttled)
      if (!autoDetectEnabledRef.current) return;
      const now = Date.now();
      if (now - lastDetectTimeRef.current < DETECT_INTERVAL_MS) return;
      lastDetectTimeRef.current = now;

      const detected = detectTrailAtPoint(map.current, point);
      const active = selectionStore.get();
      const autoDetectedTrail =
        active?.kind === 'trail' && active.autoDetected
          ? active.trailName
          : null;
      const threshold =
        autoDetectedTrail === null ? DETECT_CONFIRM_COUNT : DETECT_SWITCH_COUNT;

      if (detected === detectCandidateRef.current) {
        detectConfirmCountRef.current++;
      } else {
        detectCandidateRef.current = detected;
        detectConfirmCountRef.current = 1;
      }

      if (detectConfirmCountRef.current < threshold) return;

      if (detected === autoDetectedTrail) return;
      selectionStore.select(
        detected
          ? { kind: 'trail', trailName: detected, autoDetected: true }
          : null,
      );
    };
    const stopHandler = () => {
      // Flush any unrendered points so the full route is briefly visible
      const pointCount = liveSegments.reduce(
        (count, segment) => count + segment.length,
        0,
      );
      if (map.current && pointCount >= 2) {
        updateRideLayer(map.current, liveSegments);
      }
      liveSegments.length = 0;
      liveSegments.push([]);
      if (map.current) removeRideLayer(map.current);
    };

    const unsubscribes = [
      onMapEvent(MAP_EVENTS.RIDE_RECORDING_UPDATE, updateHandler),
      onMapEvent(MAP_EVENTS.RIDE_RECORDING_STOP, stopHandler),
    ];
    return () => {
      for (const unsubscribe of unsubscribes) unsubscribe();
    };
  }, [selectionStore]);

  // Pause auto-centering (but keep tracking/compass mode active) when the
  // user interacts with the map via drag, pinch-zoom, or scroll-wheel.
  function initializeGestureWatch() {
    if (!map.current) return;

    const pauseRecenter = () => {
      pauseRecenterUntil.current = Date.now() + PAUSE_GESTURE_MS;
    };

    map.current.on('dragstart', pauseRecenter);
    map.current.on('wheel', pauseRecenter);
    map.current.on('movestart', (event) => {
      if (event.originalEvent) cameraFitRef.current = null;
    });
  }

  // Keep a fitted selection clear of a phone sheet as it settles at a new
  // height. Sheets report once per settle, and two can report in one hand-off
  // (one leaving, one arriving), so the re-fit waits for the next frame.
  useEffect(() => {
    let frame = 0;
    const refit = () => {
      frame = 0;
      const fit = cameraFitRef.current;
      if (!fit || !map.current) return;
      // Follow-me owns the camera while it is on (it re-centres the rider
      // above the sheet itself).
      if (trackingRef.current.isTracking) return;
      if (fit.selection !== undefined && selectionStore.get() !== fit.selection)
        return;
      pauseRecenterUntil.current = Date.now() + PAUSE_FLY_MS;
      fit.redo(prefersReducedMotion() ? 0 : SHEET_REFIT_MS);
    };
    const unsubscribe = onSheetInsetChange(() => {
      if (!frame) frame = requestAnimationFrame(refit);
    });
    return () => {
      unsubscribe();
      cancelAnimationFrame(frame);
    };
  }, [selectionStore]);

  // Following the rider moves the camera away from any earlier fit.
  useEffect(() => {
    if (tracking.isTracking) cameraFitRef.current = null;
  }, [tracking.isTracking]);

  const renderRouteSelection = useCallback(
    (selection: MapSelection) => {
      if (selection?.kind === 'route') {
        updateRouteSelection(selection.routeId, {
          selected: 0.8,
          unselected: 0.2,
        });
      } else {
        const dimmed =
          selection?.kind === 'trail' ||
          selection?.kind === 'area' ||
          selection?.kind === 'ride' ||
          Object.values(markerLayersVisibleRef.current).some(Boolean);
        const opacity = dimmed ? 0.1 : 1;
        updateRouteSelection(null, { selected: opacity, unselected: opacity });
      }
    },
    [updateRouteSelection],
  );

  const renderSelection = useCallback(
    (
      currentMap: mapboxgl.Map,
      selection: MapSelection,
      previous: MapSelection,
    ) => {
      // Profile completion updates the pane without repainting the same OSM line.
      if (
        selection?.kind === 'osm' &&
        previous?.kind === 'osm' &&
        selection.lines === previous.lines
      )
        return;

      renderRouteSelection(selection);
      if (previous?.kind === 'osm' && selection?.kind !== 'osm') {
        clearOsmTrailHighlight(currentMap);
      }
      if (previous?.kind === 'ride' && previous.ride)
        removeRideLayer(currentMap);
      if (selection?.kind !== 'area') {
        updateMtnBikeOpacity(
          currentMap,
          selection?.kind === 'trail' ? selection.trailName : null,
        );
      }

      if (isRecordingRef.current && !selection) {
        autoDetectEnabledRef.current = true;
        detectCandidateRef.current = null;
        detectConfirmCountRef.current = 0;
      } else if (
        isRecordingRef.current &&
        !(selection?.kind === 'trail' && selection.autoDetected)
      ) {
        autoDetectEnabledRef.current = false;
      }

      let bounds: mapboxgl.LngLatBounds | undefined | null;
      switch (selection?.kind) {
        case 'route': {
          const route = bikeRoutes.find(({ id }) => id === selection.routeId);
          if (route) showToast(route.name);
          bounds = route?.bounds ?? toLngLatBounds(route?.defaultBounds);
          break;
        }
        case 'trail': {
          const trail = getMountainBikeTrails().find(
            (trail) => trail.trailName === selection.trailName,
          );
          if (trail) {
            showToast(trail.displayName);
            trail.bounds ??=
              calculateTrailBounds(currentMap, selection.trailName) ??
              undefined;
          }
          if (!selection.autoDetected)
            bounds = trail?.bounds ?? toLngLatBounds(trail?.defaultBounds);
          break;
        }
        case 'area': {
          const trails = getMountainBikeTrails();
          highlightMtnBikeArea(currentMap, trails, selection.areaName);
          showToast(selection.areaName);
          bounds = getAreaBounds(trails, selection.areaName);
          break;
        }
        case 'osm':
          highlightOsmTrail(currentMap, selection.lines);
          break;
        case 'ride': {
          if (!selection.ride || isRecordingRef.current) break;
          const {
            points,
            bounds: [swLng, swLat, neLng, neLat],
          } = selection.ride;
          addSelectedRideLayer(currentMap, points);
          bounds = new mapboxgl.LngLatBounds([swLng, swLat], [neLng, neLat]);
          break;
        }
      }

      const fitBounds = bounds;
      cameraFitRef.current =
        fitBounds && selection
          ? {
              selection,
              redo: (durationMs) =>
                flyToBounds(currentMap, fitBounds, { durationMs }),
            }
          : null;
      if (bounds) {
        pauseRecenterUntil.current = Date.now() + PAUSE_FLY_MS;
        flyToBounds(currentMap, bounds);
      }
    },
    [bikeRoutes, renderRouteSelection, showToast],
  );

  // Paints a selection the map already shows into a freshly loaded style,
  // which has none of it. Unlike renderSelection: no camera move, no toast.
  const repaintSelection = useCallback(
    (currentMap: mapboxgl.Map, selection: MapSelection) => {
      renderRouteSelection(selection);
      if (selection?.kind !== 'area') {
        updateMtnBikeOpacity(
          currentMap,
          selection?.kind === 'trail' ? selection.trailName : null,
        );
      }
      switch (selection?.kind) {
        case 'area':
          highlightMtnBikeArea(
            currentMap,
            getMountainBikeTrails(),
            selection.areaName,
          );
          break;
        case 'osm':
          highlightOsmTrail(currentMap, selection.lines);
          break;
        case 'ride':
          if (selection.ride && !isRecordingRef.current) {
            addSelectedRideLayer(currentMap, selection.ride.points);
          }
          break;
      }
    },
    [renderRouteSelection],
  );

  // Handle layer toggle events
  const handleLayerToggle = useCallback(
    async ({ layer, visible }: MapEventDetails['layer-toggle']) => {
      // Record the desired state before the map-exists guard below. These refs
      // are what style.load replays, so writing them after the bail-out made
      // that recovery unreachable for the toggles it was meant to catch.
      if (layer === 'osmTrails') {
        osmTrailsVisibleRef.current = visible;
        if (!visible && selectionStore.get()?.kind === 'osm')
          selectionStore.select(null);
      }
      if (layer === 'bikeNetwork') bikeNetworkVisibleRef.current = visible;
      if (
        layer === 'attractions' ||
        layer === 'bikeResources' ||
        layer === 'bikeRentals'
      ) {
        markerLayersVisibleRef.current[layer] = visible;
        if (layer === 'bikeRentals') bikeRentalsVisibleRef.current = visible;
      }

      if (!map.current) {
        return;
      }

      // Nationwide OSM bike trails are an independent vector layer (not a marker
      // group), so just flip their visibility. Remember the desired state so it
      // can be replayed if the style hadn't finished loading yet.
      if (layer === 'osmTrails') {
        setOsmTrailsVisible(map.current, visible);
        return;
      }

      if (layer === 'bikeNetwork') {
        // Lazy-attach the (multi-MB) network GeoJSON on first enable rather than
        // at startup, so users who never open it don't pay the download. No
        // isStyleLoaded() gate: it reports false during any pending style
        // mutation (which would silently swallow the toggle), and the ensure/set
        // helpers are idempotent and internally guarded. The init handler also
        // replays the ref for pre-style-load toggles.
        if (bikeNetworkUrl) {
          if (visible) ensureBikeNetworkSource(map.current, bikeNetworkUrl);
          setBikeNetworkVisible(map.current, visible);
        }
        return;
      }

      // Clear a selected route before any asynchronous marker work.
      const selection = selectionStore.get();
      if (visible && selection?.kind === 'route') selectionStore.select(null);
      else if (!selection) renderRouteSelection(null);

      if (layer === 'bikeRentals') {
        if (visible) {
          bikeRentalMarkers.current.hide();

          try {
            const rentalLocations = await fetchBikeRentalLocations();

            // The user may have toggled the layer back off (or the map may have
            // unmounted) while the GBFS fetch was in flight — don't re-show.
            if (!bikeRentalsVisibleRef.current || !map.current) {
              return;
            }

            const markers = rentalLocations.map((location) =>
              createBikeRentalMarker(location),
            );

            bikeRentalMarkers.current.setMarkers(markers);
            bikeRentalMarkers.current.show(map.current);
          } catch (error) {
            console.error('Error fetching bike rental data:', error);
          }
        } else {
          bikeRentalMarkers.current.hide();
        }
      }

      if (layer === 'attractions') {
        if (visible) {
          bikeResourceMarkers.current.hide();

          attractionMarkers.current.show(map.current);
        } else {
          attractionMarkers.current.hide();
        }
      }

      if (layer === 'bikeResources') {
        if (visible) {
          attractionMarkers.current.hide();

          if (bikeResourceMarkers.current.length === 0) {
            const markers = bikeResources.map((resource) =>
              createBikeResourceMarker(resource),
            );
            bikeResourceMarkers.current.setMarkers(markers);
          }

          bikeResourceMarkers.current.show(map.current);
        } else {
          bikeResourceMarkers.current.hide();
        }
      }
    },
    [renderRouteSelection, selectionStore],
  );

  // Handler for centering on a specific location
  const handleCenterLocation = useCallback(
    async ({ location }: MapEventDetails['center-location']) => {
      if (!map.current) {
        return;
      }

      // A bounds payload (e.g. the dockless fleet summary) fits the whole extent
      // rather than flying to a single point. maxZoom keeps a tight/one-vehicle
      // fleet from zooming all the way in.
      if (location.bounds) {
        const corners = (
          location.bounds as [[number, number], [number, number]]
        ).flat();
        // A non-finite corner (malformed feed coord) would make fitBounds throw.
        if (corners.every((n) => Number.isFinite(n))) {
          const currentMap = map.current;
          const fleetBounds = location.bounds;
          const fit = (durationMs: number) =>
            currentMap.fitBounds(fleetBounds, {
              ...boundsPadding(currentMap),
              maxZoom: 16,
              duration: durationMs,
              essential: true,
            });
          pauseRecenterUntil.current = Date.now() + PAUSE_FLY_MS;
          fit(1000);
          // On a phone the menu drops to its peek right after this; the
          // sheet's next settle redoes the fit for the space it leaves.
          cameraFitRef.current = { redo: fit };
        }
        return;
      }

      let coordinates: [number, number] | null = null;

      const { latitude, longitude } = location;
      if (
        typeof latitude === 'number' &&
        typeof longitude === 'number' &&
        Number.isFinite(latitude) &&
        Number.isFinite(longitude)
      ) {
        coordinates = [longitude, latitude];
      }
      // If we have an address, geocode it
      else if (location.address && mapConfig.provider.accessToken) {
        coordinates = await geocodeAddress(
          location.address,
          mapConfig.provider,
        );
      }

      if (coordinates && map.current) {
        const currentMap = map.current;
        const center = coordinates;
        const flyThere = (durationMs: number) =>
          currentMap.flyTo({
            center,
            // Centred in the part of the map a phone sheet leaves visible.
            offset: [0, -getSheetInset() / 2],
            zoom: 17,
            essential: true,
            duration: durationMs,
          });
        pauseRecenterUntil.current = Date.now() + PAUSE_FLY_MS;
        flyThere(1000);
        cameraFitRef.current = { redo: flyThere };

        // Create a temporary highlight marker using React component
        const marker = createHighlightMarker(coordinates[0], coordinates[1]);

        // Only add to map if it exists
        if (map.current) {
          marker.addTo(map.current);
        }

        // Remove the highlight marker after animation
        setTimeout(() => {
          marker.remove();
        }, 3000);

        // Read marker-layer visibility from the ref, not state: the LAYER_TOGGLE
        // dispatches below run their handler synchronously, so the ref reflects
        // the just-enabled layer while this closure's state is still stale.
        const markersVisible = markerLayersVisibleRef.current;

        // Attraction cards carry the Payload id. Several locations can share coordinates.
        if (typeof location.id === 'number') {
          if (!markersVisible.attractions) {
            dispatchMapEvent(MAP_EVENTS.LAYER_TOGGLE, {
              layer: 'attractions',
              visible: true,
            });
          }
          const marker = attractionMarkers.current.findAttractionById(
            location.id,
          );
          if (marker) attractionMarkers.current.openPopupFor(marker);
          return;
        }

        const isAttraction = findLocationInArray(attractions, coordinates);

        if (isAttraction && !markersVisible.attractions) {
          // Toggle attractions layer on
          dispatchMapEvent(MAP_EVENTS.LAYER_TOGGLE, {
            layer: 'attractions',
            visible: true,
          });
        }

        // Check if this location is a bike resource - show the markers if they're not already shown
        const isBikeResource = findLocationInArray(bikeResources, coordinates);

        if (isBikeResource && !markersVisible.bikeResources) {
          // Toggle bike resources layer on
          dispatchMapEvent(MAP_EVENTS.LAYER_TOGGLE, {
            layer: 'bikeResources',
            visible: true,
          });
        }

        // Check if this location is a bike rental - show the markers if they're not already shown
        const isBikeRental = bikeRentalMarkers.current.findByCoordinates(
          coordinates[0],
          coordinates[1],
        );

        if (isBikeRental && !markersVisible.bikeRentals) {
          // Toggle bike rentals layer on
          dispatchMapEvent(MAP_EVENTS.LAYER_TOGGLE, {
            layer: 'bikeRentals',
            visible: true,
          });
        }

        // Check if this is an attraction, bike resource, or bike rental and show the popup
        if (markerLayersVisibleRef.current.attractions) {
          const attractionMarker = attractionMarkers.current.findByCoordinates(
            coordinates[0],
            coordinates[1],
          );
          if (attractionMarker) {
            attractionMarkers.current.openPopupFor(attractionMarker);
          }
        }

        if (markerLayersVisibleRef.current.bikeResources) {
          const bikeMarker = bikeResourceMarkers.current.findByCoordinates(
            coordinates[0],
            coordinates[1],
          );
          if (bikeMarker) {
            bikeResourceMarkers.current.openPopupFor(bikeMarker);
          }
        }

        if (markerLayersVisibleRef.current.bikeRentals) {
          const rentalMarker = bikeRentalMarkers.current.findByCoordinates(
            coordinates[0],
            coordinates[1],
          );
          if (rentalMarker) {
            bikeRentalMarkers.current.openPopupFor(rentalMarker);
          }
        }
      }
    },
    [attractions],
  );

  // Sidebar → map commands. useMapEvent reads the latest handler through a
  // ref, so a handler whose dependencies change doesn't re-register (and
  // miss an event in the gap).
  useMapEvent(MAP_EVENTS.LAYER_TOGGLE, handleLayerToggle);
  useMapEvent(MAP_EVENTS.CENTER_LOCATION, handleCenterLocation);
  // Toasts from other components (sidebar, rides panel, elevation pane).
  useMapEvent(MAP_EVENTS.TOAST, ({ message }) => showToast(message));

  // Elevation profile hover marker
  useEffect(() => {
    let marker: mapboxgl.Marker | null = null;

    const el = document.createElement('div');
    el.style.width = '12px';
    el.style.height = '12px';
    el.style.borderRadius = '50%';
    el.style.backgroundColor = '#3b82f6';
    el.style.border = '2px solid white';
    el.style.boxShadow = '0 1px 4px rgba(0,0,0,0.4)';

    const unsubscribe = onMapEvent(
      MAP_EVENTS.ELEVATION_HOVER,
      ({ lng, lat }) => {
        if (lng === null || lat === null) {
          if (marker) {
            marker.remove();
            marker = null;
          }
          return;
        }
        if (!map.current) return;
        if (!marker) {
          marker = new mapboxgl.Marker({ element: el, anchor: 'center' })
            .setLngLat([lng, lat])
            .addTo(map.current);
        } else {
          marker.setLngLat([lng, lat]);
        }
      },
    );

    return () => {
      unsubscribe();
      if (marker) marker.remove();
    };
  }, []);

  useEffect(
    () =>
      onMapReady(() => {
        attractionMarkers.current.setMarkers(
          attractions.map(createAttractionMarker),
        );
        if (map.current && markerLayersVisibleRef.current.attractions) {
          attractionMarkers.current.show(map.current);
        }
      }),
    [attractions],
  );

  // Initialize map on component mount. The same effect keeps it current:
  // regaining signal or returning to the app fetches the trails and routes
  // again when the map shows saved copies, lacks its routes or has been open
  // for a while, and gets the basemap back when a launch without signal left
  // the map failed or on the blank offline style (utils/basemap-recovery).
  useEffect(() => {
    if (map.current) {
      return; // already initialized
    }

    // Without a token every Mapbox call throws; MapUnavailable renders instead.
    if (!hasMapboxToken) {
      return;
    }

    let compassButton: Element | null = null;
    let unsubscribeSelection: (() => void) | undefined;
    let resizeTimer: ReturnType<typeof setTimeout> | null = null;
    let cancelled = false;
    const styleRequestController = new AbortController();
    // The current map instance finished initializing.
    let isReady = false;
    // The last initialization threw; mirrors `mapFailed` for this closure.
    let hasFailed = false;
    // A style swap is under way: the map has none of the app's layers and
    // its style refuses edits until the swap settles.
    let isRestoringStyle = false;
    let isRecovering = false;
    let recoveryAttempt = 0;
    let recoveryTimer: ReturnType<typeof setTimeout> | null = null;
    let lastLoadedAtMs = Date.now();
    // The route answer the map draws, kept to draw it again after a swap.
    let routeCollection: FeatureCollection | null = null;
    // What the click handler queries; set whenever the layers are added.
    let routeLayerIds: string[] = [];
    let curatedTrailLayerIds: string[] = [];
    // Mapbox keeps layer listeners across style swaps: register each once.
    const cursorLayerIds = new Set<string>();
    let previousSelection: MapSelection = null;

    const configuredInlineRouteIds = runtimeRouteIds(
      bikeRoutes,
      inlineBikeRouteIds,
    );
    const routesDeclareSources = bikeRoutes.every(
      (route) => route.geometrySource,
    );
    const canPruneStudioRoutes =
      Boolean(bikeRoutesUrl) &&
      (routesDeclareSources
        ? bikeRoutes.every((route) => route.geometrySource !== 'studio')
        : !inlineBikeRouteIds);
    // Runtime-owned routes never fall back to same-named Studio layers.
    // If the database has no usable geometry, that route remains absent.
    const inlineRouteIds = new Set(configuredInlineRouteIds);
    const inlineRoutes = bikeRoutes.filter((route) =>
      inlineRouteIds.has(route.id),
    );
    // Casual embeds skip the trail stack and its tile traffic. MTB embeds
    // attach it because their sidebar and deep links expose trails.
    const showTrails = !isEmbedRef.current || isMtbEmbed;

    const handleCompassButtonClick = () => {
      trackingRef.current.exitCompassMode();
    };

    const registerPointerCursors = (
      targetMap: mapboxgl.Map,
      layerIds: readonly string[],
    ) => {
      for (const layerId of layerIds) {
        if (cursorLayerIds.has(layerId)) continue;
        cursorLayerIds.add(layerId);
        registerPointerCursor(targetMap, layerId);
      }
    };

    // Directional arrows for inline routes draw from the route answer.
    const attachArrows = (targetMap: mapboxgl.Map) => {
      routeArrows.current?.remove();
      routeArrows.current = attachRouteArrows(
        targetMap,
        bikeRoutes,
        inlineRouteIds,
        targetMap.getLayer(BIKE_ROUTE_LAYER_ID) ? routeCollection : null,
      );
    };

    // Everything the app adds to a loaded style. A style swap discards all
    // of it, so this runs for every style the map loads.
    const attachStyleContent = (targetMap: mapboxgl.Map) => {
      const routeBeforeId = routeLabelLayerId(targetMap.getStyle().layers);

      hideStyleLayers(targetMap, [
        ...hiddenStyleLayerIds,
        ...inactiveStyleRouteLayerIds(bikeRoutes, configuredInlineRouteIds),
      ]);

      if (bikeRoutesUrl) {
        ensureInlineRoutes(
          targetMap,
          routeCollection,
          inlineRoutes,
          routeBeforeId,
        );
      }

      const combinedRouteLayer = targetMap.getLayer(BIKE_ROUTE_LAYER_ID);

      // Cities can still rely on route layers baked into the Studio style
      // while they migrate to the shared GeoJSON source. Preserve that
      // path. A city can migrate one route at a time, so style every route
      // not supplied by the shared GeoJSON layer.
      for (const route of bikeRoutes) {
        if (inlineRouteIds.has(route.id)) {
          continue;
        }
        const layer = targetMap.getLayer(route.id);
        if (layer?.type !== 'line' || !('source' in layer)) {
          continue;
        }

        targetMap.setPaintProperty(layer.id, 'line-width', route.defaultWidth);
        targetMap.setPaintProperty(layer.id, 'line-color', route.color);
        targetMap.setPaintProperty(layer.id, 'line-opacity', 0.2);
        targetMap.setLayoutProperty(layer.id, 'line-cap', 'round');
        targetMap.setLayoutProperty(layer.id, 'line-join', 'round');
        targetMap.setLayoutProperty(layer.id, 'visibility', 'visible');

        targetMap.moveLayer(layer.id, routeBeforeId);

        const casingId = `${layer.id}-casing`;
        if (!targetMap.getLayer(casingId)) {
          targetMap.addLayer(
            {
              id: casingId,
              type: 'line',
              source: layer.source,
              ...('source-layer' in layer && layer['source-layer']
                ? { 'source-layer': layer['source-layer'] }
                : {}),
              layout: { 'line-cap': 'round', 'line-join': 'round' },
              paint: {
                'line-color': '#ffffff',
                'line-width': route.defaultWidth + 2,
                'line-opacity': 0.3,
              },
              ...('filter' in layer && layer.filter
                ? { filter: layer.filter }
                : {}),
            },
            layer.id,
          );
        }
      }

      routeLayerIds = [
        ...(combinedRouteLayer ? [BIKE_ROUTE_LAYER_ID] : []),
        ...bikeRoutes
          .filter((route) => !inlineRouteIds.has(route.id))
          .map((route) => route.id)
          .filter((layerId) => targetMap.getLayer(layerId)),
      ];

      if (showTrails) {
        // Initialize all mountain bike trail layers. The MTB tileset
        // isn't included in the Mapbox Studio style, so attach it first.
        ensureMtnBikeSource(targetMap);
        initMtnBikeColors(targetMap);
        initMtnBikeLayers(targetMap);
      }

      // The optimized style path removes orphan trail data before load.
      // Keep this as a visual fallback if fetching that style failed.
      hideStrayStyleLayers(targetMap);

      if (showTrails) {
        // Attach the nationwide OSM bike-trails layer (hidden until toggled).
        // Its clicks are handled after the curated route/MTB query, so
        // curated trails win overlapping clicks. Replay any toggle the user
        // flipped before the style finished loading.
        ensureOsmTrailsSource(targetMap);
        if (osmTrailsVisibleRef.current) {
          setOsmTrailsVisible(targetMap, true);
        }
      }

      // The classified bike-network overlay (Casual mode) is lazy-attached
      // on first toggle (its GeoJSON is multi-MB). Only replay here if the
      // user already enabled it before the style finished loading.
      if (bikeNetworkUrl && bikeNetworkVisibleRef.current) {
        ensureBikeNetworkSource(targetMap, bikeNetworkUrl);
        setBikeNetworkVisible(targetMap, true);
      }
      if (showTrails) {
        // Apply unselected defaults (opacity/width) through the shared
        // helper so deselect and init stay in sync — see updateMtnBikeOpacity.
        updateMtnBikeOpacity(targetMap, null);
      }

      curatedTrailLayerIds = (showTrails ? TRAIL_LAYERS : [])
        .map((cfg) => cfg.layerId)
        .filter((layerId) => targetMap.getLayer(layerId));

      registerPointerCursors(targetMap, [
        ...routeLayerIds,
        ...curatedTrailLayerIds,
        ...(showTrails ? [OSM_TRAILS_HIT_LAYER_ID] : []),
      ]);
    };

    const applySelection = () => {
      const currentMap = map.current;
      // A swap repaints the selection once the new style has loaded.
      if (!currentMap || isRestoringStyle) return;
      const selection = selectionStore.get();
      const last = previousSelection;
      previousSelection = selection;
      renderSelection(currentMap, selection, last);
    };

    // Everything the init effect set up for the current map instance.
    const disposeMap = () => {
      isReady = false;
      compassButton?.removeEventListener('click', handleCompassButtonClick);
      compassButton = null;
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = null;

      unsubscribeSelection?.();
      unsubscribeSelection = undefined;

      routeArrows.current?.remove();
      routeArrows.current = null;
      cursorLayerIds.clear();

      if (map.current) {
        map.current.remove();
        map.current = null;
      }

      // The flag describes this map instance. Leaving it set would make
      // listeners on a remounted tree (Strict Mode, Fast Refresh) dispatch
      // immediately against a map that no longer exists, skipping the
      // MAP_READY listener that would have recovered them.
      clearMapReady();
    };

    // `prefetchedStyle` is a style a recovery attempt has already fetched.
    const initializeMap = async (
      prefetchedStyle?: mapboxgl.StyleSpecification,
    ) => {
      try {
        // Ensure FontAwesome is loaded
        ensureFontAwesomeLoaded();

        // Expose map for console debugging (e.g. querying tileset features)
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (window as any).__map = null;
        const [mapStyle, fetchedRoutes] = await Promise.all([
          prefetchedStyle ??
            loadOptimizedMapStyle(
              mapConfig.provider,
              canPruneStudioRoutes,
              styleRequestController.signal,
            ),
          bikeRoutesUrl && !isMtbEmbed
            ? fetchRouteCollection(bikeRoutesUrl, styleRequestController.signal)
            : Promise.resolve(null),
        ]);
        const container = mapContainer.current;
        if (cancelled || !container) return;
        routeCollection = fetchedRoutes;

        const newMap = new mapboxgl.Map({
          container,
          style: mapStyle,
          center: embedOptions.center ?? mapConfig.defaultView.center,
          zoom: embedOptions.zoom ?? mapConfig.defaultView.zoom,
          pitch: mapConfig.defaultView.pitch,
          bearing: mapConfig.defaultView.bearing,
          antialias: false,
          performanceMetricsCollection: false,
        });

        map.current = newMap;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (window as any).__map = newMap;

        // Add basic controls
        newMap.addControl(new mapboxgl.NavigationControl());

        // Registered before the load await, not after it: a token that is
        // present but revoked makes the style request fail, 'load' never
        // fires, and an error handler installed further down would never be
        // reached — the map would hang silently with a clean console.
        newMap.on('error', (event: { error?: Error }) => {
          console.error('Map error:', event.error);
        });

        // Wait for the style to load, but give up if it errors so the
        // fallback can render instead of waiting forever. Offline, a style
        // that cannot load is swapped for the blank offline one.
        await waitForMapLoad(newMap);
        if (cancelled || map.current !== newMap) return;

        attachStyleContent(newMap);
        attachArrows(newMap);

        // Route geometry ships with precalculated bounds, avoiding source
        // scans during initialization and keeping the interaction path fast.
        initRouteBoundsFromDefaults(bikeRoutes);
        if (showTrails) initTrailBoundsFromDefaults(getMountainBikeTrails());

        // One screen-space query replaces a wide transparent layer for every
        // route and curated trail. It preserves a 24px tap target while
        // removing layers the renderer otherwise evaluates on every frame.
        // Check curated routes and trails before the nationwide OSM layer.
        newMap.on('click', (e) => {
          if (e.defaultPrevented) return;
          const target = e.originalEvent.target as HTMLElement;
          if (!newMap.getCanvas().contains(target)) return;

          const routeFeature = queryNearbyLineFeatures(
            newMap,
            e.point,
            routeLayerIds,
          )[0];
          if (routeFeature) {
            const routeId =
              routeFeature.layer?.id === BIKE_ROUTE_LAYER_ID
                ? routeFeature.properties?.id
                : routeFeature.layer?.id;
            if (bikeRoutes.some((route) => route.id === routeId)) {
              e.preventDefault();
              selectionStore.select(
                { kind: 'route', routeId },
                {
                  isRiderChoice: true,
                },
              );
              return;
            }
          }

          const trailFeature = queryNearbyLineFeatures(
            newMap,
            e.point,
            curatedTrailLayerIds,
          )[0];
          if (trailFeature) {
            const cfg = TRAIL_LAYERS.find(
              (candidate) => candidate.layerId === trailFeature.layer?.id,
            );
            const rawName = cfg
              ? trailFeature.properties?.[cfg.trailProp]
              : undefined;
            const trailName =
              cfg && rawName !== undefined
                ? cfg.matchBy === 'osmId'
                  ? trailNameForOsmId(rawName)
                  : String(rawName)
                : null;
            if (trailName) {
              e.preventDefault();
              selectionStore.select(
                { kind: 'trail', trailName },
                {
                  isRiderChoice: true,
                },
              );
              return;
            }
          }

          const osm = osmTrailsVisibleRef.current
            ? osmTrailAtPoint(newMap, e)
            : null;
          if (osm) {
            e.preventDefault();
            void selectionStore.selectOsmTrail(osm.lines, osm.loadProfile);
          } else {
            selectionStore.select(null);
          }
        });

        // Tapping the Mapbox north-arrow compass button should exit
        // compass (heading-up) mode so the bearing stays north.
        compassButton = newMap
          .getContainer()
          .querySelector('.mapboxgl-ctrl-compass');
        compassButton?.addEventListener('click', handleCompassButtonClick);

        // Force a resize to ensure proper display
        resizeTimer = setTimeout(() => {
          if (map.current) {
            map.current.resize();
          }
        }, 100);

        // Do NOT start the GPS watch here — it begins only when the user
        // enables tracking or starts recording (see useLocationTracking).
        initializeGestureWatch();

        // Debug: click map to simulate GPS location
        if (mapConfig.debug.simulateLocation) {
          newMap.on('click', (e) => {
            dispatchMapEvent(MAP_EVENTS.LOCATION_UPDATE, {
              lng: e.lngLat.lng,
              lat: e.lngLat.lat,
            });
          });
        }

        // Clear existing marker managers before initialization
        bikeResourceMarkers.current.clear();
        bikeRentalMarkers.current.clear();

        // Pre-create bike resource markers
        const bikeResourceMarkerList = bikeResources.map((resource) =>
          createBikeResourceMarker(resource),
        );
        bikeResourceMarkers.current.setMarkers(bikeResourceMarkerList);

        // Update accuracy circle on zoom — synchronous so circle resizes in
        // the same frame as the map (RAF batching caused a 1-frame lag)
        newMap.on('zoom', () => trackingRef.current.syncAccuracyCircle());

        // Signal that the map is fully initialized and ready for events.
        // Sets a flag first so late listeners (which registered after this
        // fires) can detect they missed the event — see utils/map-ready.
        // A teardown may have run while this async init was mid-flight
        // (Strict Mode's double-mount, Fast Refresh). Signalling ready then
        // would fire onMapReady consumers at a map that no longer exists.
        if (map.current !== newMap) return;
        previousSelection = null;
        unsubscribeSelection = selectionStore.subscribe(applySelection);
        applySelection();
        isReady = true;
        recoveryAttempt = 0;
        if (hasFailed) {
          hasFailed = false;
          setMapFailed(false);
        }
        setMapReady();
        // After Mapbox's 'load': the map is drawn, not a grey placeholder.
        announcePageReady();
        // After the map is up, so it never competes with the first draw.
        saveOfflineCopies(
          activeCityId,
          getMountainBikeTrails().map(slugForTrail),
        );
      } catch (error) {
        if (!cancelled) {
          console.error('Error initializing map:', error);
          hasFailed = true;
          setMapFailed(true);
        }
      }
    };

    // Swaps the fetched basemap in for the offline style, then adds the
    // app's layers and the current selection to whichever style loaded.
    const restoreBasemap = async (
      currentMap: mapboxgl.Map,
      style: mapboxgl.StyleSpecification,
    ) => {
      isRestoringStyle = true;
      let isRestored: boolean;
      try {
        isRestored = await restoreMapStyle(currentMap, style);
      } finally {
        isRestoringStyle = false;
      }
      if (cancelled || map.current !== currentMap) return false;
      attachStyleContent(currentMap);
      attachArrows(currentMap);
      // A selection made during the swap still gets its camera move and
      // toast; one the map already showed is only painted again.
      if (selectionStore.get() === previousSelection) {
        repaintSelection(currentMap, previousSelection);
      } else {
        applySelection();
      }
      return isRestored;
    };

    const refreshContentIfStale = () => {
      const currentMap = map.current;
      if (!currentMap || !isReady || isRestoringStyle) return;
      const nowMs = Date.now();
      const isStale = shouldRefreshMapContent({
        isOnline: navigator.onLine,
        isVisible: document.visibilityState === 'visible',
        lastLoadedAtMs,
        nowMs,
        isShowingSavedCopies: getOldestSavedContentMs() !== null,
        isMissingRoutes:
          Boolean(bikeRoutesUrl) &&
          inlineRoutes.length > 0 &&
          !currentMap.getSource(BIKE_ROUTE_SOURCE_ID),
      });
      if (!isStale) return;
      lastLoadedAtMs = nowMs;
      void refreshMapContent(currentMap, bikeRoutesUrl, inlineRoutes).then(
        ({ routeCollection: freshRoutes, didAddRouteLayer }) => {
          if (cancelled || map.current !== currentMap) return;
          if (freshRoutes) routeCollection = freshRoutes;
          if (!didAddRouteLayer) return;
          // The first route answer after a failed launch: make the new
          // layer clickable and give it arrows and the selection's opacity.
          routeLayerIds = [
            BIKE_ROUTE_LAYER_ID,
            ...routeLayerIds.filter((id) => id !== BIKE_ROUTE_LAYER_ID),
          ];
          registerPointerCursors(currentMap, [BIKE_ROUTE_LAYER_ID]);
          attachArrows(currentMap);
          renderRouteSelection(selectionStore.get());
        },
      );
    };

    const currentRecoveryStep = () => {
      const currentMap = map.current;
      return basemapRecoveryStep({
        hasFailed,
        isShowingOfflineStyle:
          isReady &&
          !isRestoringStyle &&
          currentMap !== null &&
          isShowingOfflineStyle(currentMap),
        isOnline: navigator.onLine !== false,
        isVisible: document.visibilityState === 'visible',
      });
    };

    const scheduleRecovery = () => {
      if (cancelled || recoveryTimer || currentRecoveryStep() === 'none') {
        return;
      }
      recoveryTimer = setTimeout(() => {
        recoveryTimer = null;
        void recoverMap();
      }, basemapRetryDelayMs(recoveryAttempt));
      recoveryAttempt += 1;
    };

    // Runs on `online`, on returning to the app and on the retry timer.
    const recoverMap = async () => {
      if (recoveryTimer) {
        clearTimeout(recoveryTimer);
        recoveryTimer = null;
      }
      if (cancelled || isRecovering) return;
      const step = currentRecoveryStep();
      if (step === 'reinitialize' || step === 'restore-style') {
        isRecovering = true;
        try {
          // The same request as a normal launch. A string is the configured
          // style URL, returned when the request failed or the style could
          // not be pruned: no basemap this attempt can be sure to load.
          const style = await loadOptimizedMapStyle(
            mapConfig.provider,
            canPruneStudioRoutes,
            styleRequestController.signal,
          );
          if (!cancelled && typeof style !== 'string') {
            if (step === 'reinitialize') {
              // Offline this is the offline style: the city's own layers on
              // grey beat "Map unavailable", and the next step restores it.
              disposeMap();
              await initializeMap(style);
            } else if (!isOfflineMapStyle(style) && map.current) {
              const isRestored = await restoreBasemap(map.current, style);
              if (isRestored) recoveryAttempt = 0;
            }
          }
        } catch (error) {
          if (!cancelled) console.warn('Could not restore the basemap.', error);
        } finally {
          isRecovering = false;
        }
      }
      if (cancelled) return;
      refreshContentIfStale();
      scheduleRecovery();
    };

    const handleOnline = () => {
      recoveryAttempt = 0;
      void recoverMap();
    };
    const handleVisibilityChange = () => {
      void recoverMap();
    };
    window.addEventListener('online', handleOnline);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    if (mapContainer.current) {
      void initializeMap().then(scheduleRecovery);
    }

    // Capture refs for cleanup
    const attractionMarkersRef = attractionMarkers.current;
    const bikeResourceMarkersRef = bikeResourceMarkers.current;
    const bikeRentalMarkersRef = bikeRentalMarkers.current;

    // Cleanup event listener
    return () => {
      cancelled = true;
      styleRequestController.abort();
      if (recoveryTimer) clearTimeout(recoveryTimer);
      window.removeEventListener('online', handleOnline);
      document.removeEventListener('visibilitychange', handleVisibilityChange);

      // Clean up all markers before removing the map
      attractionMarkersRef.clear();
      bikeResourceMarkersRef.clear();
      bikeRentalMarkersRef.clear();

      disposeMap();
    };
    // embedOptions is read only for its value at mount time (the initial
    // center/zoom); this effect must still only run once on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []); // Empty dependency array - only run once on mount

  // Reset trail detection state when returning from background so detection
  // starts fresh instead of requiring stale confirmation counts
  useEffect(() => {
    const handleVisibility = () => {
      if (document.visibilityState !== 'visible') return;
      if (!autoDetectEnabledRef.current) return;

      detectCandidateRef.current = null;
      detectConfirmCountRef.current = 0;
      lastDetectTimeRef.current = 0;
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () =>
      document.removeEventListener('visibilitychange', handleVisibility);
  }, []);

  // Enable location tracking when recording starts, disable when it stops
  // Also toggle CSS class on map container for Mapbox control positioning
  const handleRecordingStart = () => {
    selectionStore.select(null);
    recordingOwnsTrackingRef.current = !tracking.isTracking;
    setRecordingActive(true);
    tracking.setTracking(true);
    mapContainer.current?.classList.add('recording-active');
    // Enable trail auto-detection
    isRecordingRef.current = true;
    autoDetectEnabledRef.current = true;
    detectCandidateRef.current = null;
    detectConfirmCountRef.current = 0;
    lastDetectTimeRef.current = 0;
  };
  const handleRecordingStop = () => {
    setRecordingActive(false);
    // Only undo what recording did: a rider who had tracking on before, or
    // who switched it on (or into compass mode) during the ride, keeps it.
    if (recordingOwnsTrackingRef.current) tracking.setTracking(false);
    recordingOwnsTrackingRef.current = false;
    mapContainer.current?.classList.remove('recording-active');
    // Clean up auto-detected trail selection
    isRecordingRef.current = false;
    const selection = selectionStore.get();
    if (selection?.kind === 'trail' && selection.autoDetected) {
      selectionStore.select(null);
    }
    autoDetectEnabledRef.current = false;
    detectCandidateRef.current = null;
    detectConfirmCountRef.current = 0;
  };

  useMapEvent(MAP_EVENTS.RIDE_RECORDING_START, handleRecordingStart);
  useMapEvent(MAP_EVENTS.RIDE_RECORDING_STOP, handleRecordingStop);

  return (
    <>
      <div ref={mapContainer} className="w-full h-full absolute inset-0" />

      {(!hasMapboxToken || mapFailed) && <MapUnavailable />}

      <EmbedAttribution />

      {/* The app's one toast host. Everything else dispatches MAP_EVENTS.TOAST.
          It sits above the sidebar and rides panel (z-950) because a toast is
          feedback for an action the rider just took in one of them — on a
          phone the open panel covers the map, and a toast behind it is lost. */}
      {toastMessage && (
        <div
          className={cn(
            'absolute left-1/2 -translate-x-1/2 bg-black/65 text-white px-6 py-3 rounded-lg text-base font-medium z-1000 shadow-[0_4px_12px_rgba(0,0,0,0.3)] pointer-events-none animate-toast-fade-in top-[calc(1.25rem+var(--safe-top))]',
            toastFadingOut && 'animate-toast-fade-out',
          )}
        >
          {toastMessage}
        </div>
      )}

      <ElevationProfile />

      {/* Location tracking toggle. It sits in the top-right control stack
          under Mapbox's zoom/compass buttons (see .mapboxgl-ctrl-top-right in
          map.css) and follows them down on a phone while recording. It used
          to sit at the bottom right, where the elevation pane covered it the
          moment a trail or ride was selected. */}
      {mapConfig.debug.showLocationTracker && (
        <div
          onClick={handleLocateTap}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              void handleLocateTap();
            }
          }}
          role="button"
          tabIndex={0}
          className={cn(
            'fixed right-[calc(18px+var(--safe-right))] top-[calc(184px+var(--safe-top))] w-10 h-10 rounded-full cursor-pointer z-501 shadow-[0_2px_4px_rgba(0,0,0,0.2)] text-white flex items-center justify-center bg-white transition-[background-color,top] duration-200 [&_svg]:w-5 active:bg-[#e5e5e5]',
            recordingActive && 'max-md:top-[calc(244px+var(--safe-top))]',
            tracking.isTracking &&
              !tracking.isCompassMode &&
              'bg-[rgb(165,240,255)] active:bg-[rgb(145,220,235)]',
            tracking.isCompassMode &&
              'bg-[rgb(100,200,255)] active:bg-[rgb(80,180,235)]',
          )}
        >
          {tracking.isCompassMode ? (
            /* Compass icon for heading-up mode */
            <svg
              viewBox="0 0 24 24"
              xmlns="http://www.w3.org/2000/svg"
              aria-hidden="true"
              role="img"
              fill="none"
              stroke="#000000"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <circle cx="12" cy="12" r="10" />
              <polygon
                points="16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88 16.24 7.76"
                fill="#000000"
              />
            </svg>
          ) : (
            /* Navigation arrow for center/off mode */
            <svg
              viewBox="0 0 100 100"
              xmlns="http://www.w3.org/2000/svg"
              aria-hidden="true"
              role="img"
              preserveAspectRatio="xMidYMid meet"
              fill="#000000"
            >
              <g>
                <path
                  d="M87.13 0a2.386 2.386 0 0 0-.64.088a2.386 2.386 0 0 0-.883.463L11.34 62.373a2.386 2.386 0 0 0 1.619 4.219l37.959-1.479l17.697 33.614a2.386 2.386 0 0 0 4.465-.707L89.486 2.79A2.386 2.386 0 0 0 87.131 0z"
                  fill="#000000"
                />
              </g>
            </svg>
          )}
        </div>
      )}
    </>
  );
});

// Shown in place of the map when no Mapbox token was compiled in. Without it a
// misconfigured deploy is a silent blank rectangle — which on a partner's page
// looks like our embed is simply broken, with the only clue in their console.
function MapUnavailable() {
  return (
    <div className="absolute inset-0 z-600 flex items-center justify-center bg-gray-100 p-6">
      <div className="max-w-sm text-center">
        <FontAwesomeIcon
          icon={faTriangleExclamation}
          className="w-8 h-8 text-gray-400"
        />
        <p className="mt-3 text-sm font-medium text-gray-800">
          Map unavailable
        </p>
        <p className="mt-1 text-sm text-gray-600">
          This site is missing its Mapbox access token, so the map could not be
          loaded.
        </p>
      </div>
    </div>
  );
}

function addSelectedRideLayer(
  currentMap: mapboxgl.Map,
  points: RecordedRide['points'],
): void {
  addRideLayer(
    currentMap,
    splitRideSegments(points).map((segment) =>
      segment.map(({ lng, lat }) => [lng, lat]),
    ),
  );
}

// Main Map component - manages layout and UI chrome
export default function BikeMap({
  attractions,
}: {
  attractions: MapFeature[];
}) {
  const { isEmbed } = useEmbed();
  return (
    <MapLegendProvider attractions={attractions}>
      <div className="w-screen h-full relative overflow-visible">
        <MapboxMap attractions={attractions} />
        {/* Ride recording needs geolocation + persistent storage — not for embeds */}
        {!isEmbed && <RidesPanel />}
      </div>
    </MapLegendProvider>
  );
}
