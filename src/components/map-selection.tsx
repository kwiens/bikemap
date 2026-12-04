'use client';

import {
  createContext,
  useContext,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import type { ElevationProfile } from '@/data/mountain-bike-trails';
import type { RecordedRide } from '@/data/ride';
import { usePlatform } from '@/platform/context';
import type { HapticsService, RideStoreService } from '@/platform/types';

type OsmSelection = {
  kind: 'osm';
  lines: [number, number][][];
  profile: ElevationProfile | null;
};

export type MapSelection =
  | { kind: 'route'; routeId: string }
  | { kind: 'trail'; trailName: string; autoDetected?: boolean }
  | { kind: 'area'; areaName: string }
  | OsmSelection
  /** `isImported`: a GPX handed to the app, shown but not saved yet. */
  | {
      kind: 'ride';
      rideId: string;
      ride: RecordedRide | null;
      isImported?: boolean;
    }
  | null;

/** The active selection is shared by the map and its UI for one page mount. */
export function MapSelectionProvider({ children }: { children: ReactNode }) {
  const { rides, haptics } = usePlatform();
  const [store] = useState(() => createMapSelection(rides, haptics));
  return (
    <MapSelectionContext.Provider value={store}>
      {children}
    </MapSelectionContext.Provider>
  );
}

export function useMapSelectionStore() {
  const store = useContext(MapSelectionContext);
  if (!store) throw new Error('MapSelectionProvider is missing');
  return store;
}

export function useMapSelection(): MapSelection {
  const { subscribe, get } = useMapSelectionStore();
  return useSyncExternalStore(subscribe, get, emptySelection);
}

function emptySelection(): MapSelection {
  return null;
}

export interface SelectOptions {
  /** The rider tapped it (on the map or in the sidebar). Plays the app's
   *  selection haptic for a route or trail; a deep link or an auto-detected
   *  trail selects silently. */
  isRiderChoice?: boolean;
}

function createMapSelection(rides: RideStoreService, haptics: HapticsService) {
  let current: MapSelection = null;
  const listeners = new Set<() => void>();

  function set(selection: MapSelection) {
    if (selection === current) return;
    current = selection;
    for (const listener of listeners) listener();
  }

  return {
    get: () => current,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    select(
      selection: Exclude<MapSelection, OsmSelection | { kind: 'ride' }>,
      { isRiderChoice = false }: SelectOptions = {},
    ) {
      set(selection);
      if (
        isRiderChoice &&
        (selection?.kind === 'route' || selection?.kind === 'trail')
      ) {
        haptics.play('selection');
      }
    },
    async selectRide(rideId: string) {
      const pending = { kind: 'ride', rideId, ride: null } as const;
      set(pending);
      try {
        const ride = await rides.load(rideId);
        if (current === pending) set(ride ? { ...pending, ride } : null);
      } catch (error) {
        if (current === pending) set(null);
        console.error('Failed to load ride:', error);
      }
    },
    /** Show a ride that is not in the store: an imported GPX. */
    showImportedRide(ride: RecordedRide) {
      set({ kind: 'ride', rideId: ride.id, ride, isImported: true });
    },
    /** The imported ride on screen was saved as `ride`. */
    showSavedRide(ride: RecordedRide) {
      const active = current;
      if (active?.kind === 'ride' && active.rideId === ride.id) {
        set({ kind: 'ride', rideId: ride.id, ride });
      }
    },
    async selectOsmTrail(
      lines: OsmSelection['lines'],
      loadProfile: () => Promise<ElevationProfile | null>,
    ) {
      const pending = { kind: 'osm', lines, profile: null } as const;
      set(pending);
      // Only ever a tap on the nationwide trails layer.
      haptics.play('selection');
      const profile = await Promise.resolve()
        .then(loadProfile)
        .catch(() => null);
      if (profile && current === pending) set({ ...pending, profile });
    },
  };
}

const MapSelectionContext = createContext<ReturnType<
  typeof createMapSelection
> | null>(null);
