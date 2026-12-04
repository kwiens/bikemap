'use client';

import {
  useState,
  useEffect,
  useRef,
  useCallback,
  useId,
  useMemo,
} from 'react';
import { MAP_EVENTS, dispatchMapEvent } from '@/events';
import {
  useMapSelection,
  useMapSelectionStore,
} from '@/components/map-selection';
import { useMapEvent } from '@/hooks/useMapEvent';
import {
  bottomSheetFor,
  getLayout,
  isMobileViewport,
  setSidebarOpen,
  toggleSidebar,
  useLayout,
  useSeedLayout,
} from '@/hooks/useLayout';
import { useOutsideTap } from '@/hooks/useOutsideTap';
import { useIsPhone } from '@/hooks/useIsPhone';
import { BottomSheet, type SheetSnap } from '@/components/sheet/BottomSheet';
import { useBackDismiss } from '@/components/sheet/sheet-history';
import { onMapReady } from '@/utils/map-ready';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import {
  faTimes,
  faLayerGroup,
  faMountain,
} from '@fortawesome/free-solid-svg-icons';

import {
  BikeRoutes,
  MountainBikeTrails,
  MapLayers,
  MapLayersSection,
  ToggleRow,
  BikeNetworkLayer,
  AttractionsList,
  BikeResourcesList,
  BikeRentalList,
  InformationSection,
  type LocationProps,
} from './sidebar';
import { getRideStyle } from './WelcomeModal';
import { getSetting, setSetting } from '@/utils/settings';
import {
  SIDEBAR_COLORS,
  SIDEBAR_SURFACE_CLASS,
  SIDEBAR_THEME_CLASS,
  TOGGLE_BTN_CLASS,
  TOGGLE_ICON_CLASS,
} from './styles';
import { cn } from '@/lib/utils';
import { mapConfig } from '@/config/map.config';
import { siteConfig } from '@/config/site.config';
import { useEmbed } from '@/components/EmbedContext';
import type { EmbedLayer } from '@/utils/embed';
import type { MapFeature } from '@/data/map-features';
import { bikeNetworkUrl, bikeResources } from '@/data/geo_data';
import { getBikeRoutes } from '@/data/route-source';
import { getMountainBikeTrails } from '@/data/trail-source';
import { peekLaunchAction } from '@/utils/launch-action';

// Main provider component
export function MapLegendProvider({
  attractions,
  children,
}: {
  attractions: MapFeature[];
  children: React.ReactNode;
}) {
  const hasAttractions = attractions.length > 0;
  const hasRoutesSection =
    getBikeRoutes().length > 0 ||
    hasAttractions ||
    bikeResources.length > 0 ||
    Boolean(mapConfig.gbfs);
  const { isEmbed, options: embedOptions } = useEmbed();
  // Embeds never carry the settings cookie, so they take the host page's
  // option instead.
  useSeedLayout(() => ({
    sidebarOpen: isEmbed
      ? embedOptions.sidebarOpen
      : (getSetting('sidebarOpen') ?? true),
  }));
  const layout = useLayout();
  const { sidebarOpen: isOpen, ridesPanelOpen } = layout;
  const isPhone = useIsPhone();
  // How far a phone sheet opens when the menu is open: half until the rider
  // drags it to full, then full until they drag it back.
  const [openSnap, setOpenSnap] = useState<'half' | 'full'>('half');
  const selection = useMapSelection();
  const { select } = useMapSelectionStore();
  const selectedRoute = selection?.kind === 'route' ? selection.routeId : null;
  const selectedTrail =
    selection?.kind === 'trail' ? selection.trailName : null;
  const [activeSection, setActiveSection] = useState<'routes' | 'trails'>(
    () => {
      if (isEmbed) {
        return embedOptions.mode === 'mtb' ? 'trails' : 'routes';
      }
      // The "Trails near me" shortcut opens on the trails, whatever was
      // last chosen; the map (Map.tsx) takes the action and follows the
      // rider.
      if (peekLaunchAction('trails-near-me')) return 'trails';
      const saved = getSetting('activeTab');
      if (saved === 'routes' && hasRoutesSection) return saved;
      if (saved === 'trails') return saved;
      if (getRideStyle() === 'mountain') return 'trails';
      return hasRoutesSection ? 'routes' : 'trails';
    },
  );
  // Embed mode is fixed to the route family chosen by the host page, so tab
  // switching remains a no-op there.
  const switchTab = (tab: 'routes' | 'trails') => {
    if (isEmbed) return;
    if (tab === 'routes' && !hasRoutesSection) return;
    setActiveSection(tab);
    setSetting('activeTab', tab);
  };
  // On a phone the switch is also the menu's peek: choosing a family there
  // opens the menu onto its list.
  const selectTab = (tab: 'routes' | 'trails') => {
    switchTab(tab);
    if (isPhone) setSidebarOpen(true);
  };
  const visibleSection = isEmbed
    ? embedOptions.mode === 'mtb'
      ? 'trails'
      : 'routes'
    : activeSection;
  // Add state for map layers
  const [showAttractions, setShowAttractions] = useState(false);
  const [showBikeResources, setShowBikeResources] = useState(false);
  const [showBikeRentals, setShowBikeRentals] = useState(false);
  const [showOsmTrails, setShowOsmTrails] = useState(false);
  const [showBikeNetwork, setShowBikeNetwork] = useState(false);
  const sidebarRef = useRef<HTMLDivElement>(null);
  const toggleButtonRef = useRef<HTMLButtonElement>(null);
  const sidebarId = useId();

  // Third-party frames drop the settings cookie anyway (no SameSite=None).
  const toggle = useCallback(
    () => toggleSidebar({ persist: !isEmbed }),
    [isEmbed],
  );

  // On a phone the sidebar overlays the map, so it gets out of the way after
  // a selection or a tap on the map. Neither is a preference worth saving.
  const closeOnMobile = useCallback(() => {
    if (isMobileViewport()) setSidebarOpen(false);
  }, []);
  useOutsideTap(
    [sidebarRef, toggleButtonRef],
    () => getLayout().sidebarOpen,
    closeOnMobile,
  );

  // The back button closes an open phone menu (to its peek). Embeds share
  // the partner page's history, so they never add to it.
  useBackDismiss('map-menu', isPhone && isOpen && !isEmbed, () =>
    setSidebarOpen(false),
  );

  const handleSheetSnap = useCallback((snap: SheetSnap | 'closed') => {
    if (snap === 'half' || snap === 'full') {
      setOpenSnap(snap);
      setSidebarOpen(true);
    } else {
      setSidebarOpen(false);
    }
  }, []);

  useEffect(() => {
    if (selection?.kind === 'route') setActiveSection('routes');
    if (selection?.kind === 'trail' || selection?.kind === 'area')
      setActiveSection('trails');
  }, [selection]);

  // Ride style chosen in the welcome modal picks the matching tab.
  useMapEvent(MAP_EVENTS.RIDE_STYLE_CHOSEN, ({ style }) => {
    switchTab(style === 'mountain' ? 'trails' : 'routes');
  });

  // Function to handle route selection
  const handleRouteSelect = useCallback(
    (routeId: string) => {
      select({ kind: 'route', routeId }, { isRiderChoice: true });
      closeOnMobile();
    },
    [closeOnMobile, select],
  );

  // Function to handle trail selection
  const handleTrailSelect = useCallback(
    (trailName: string) => {
      select({ kind: 'trail', trailName }, { isRiderChoice: true });
      closeOnMobile();
    },
    [closeOnMobile, select],
  );

  const handleAreaSelect = useCallback(
    (areaName: string) => {
      select({ kind: 'area', areaName });
    },
    [select],
  );

  // Helper to toggle a layer with radio-button behavior:
  // turning one layer ON turns the other two OFF
  const toggleLayer = useCallback(
    (layer: 'attractions' | 'bikeResources' | 'bikeRentals') => {
      const stateMap = {
        attractions: showAttractions,
        bikeResources: showBikeResources,
        bikeRentals: showBikeRentals,
      };
      const setterMap = {
        attractions: setShowAttractions,
        bikeResources: setShowBikeResources,
        bikeRentals: setShowBikeRentals,
      };

      const turningOn = !stateMap[layer];

      // Update state and dispatch events for all layers. OFF events go out
      // before the ON so listeners never see two layers active at once.
      const keys = Object.keys(stateMap) as Array<keyof typeof stateMap>;
      const changed = keys.filter(
        (key) => stateMap[key] !== (key === layer ? turningOn : false),
      );
      const ordered = [
        ...changed.filter((key) => key !== layer),
        ...changed.filter((key) => key === layer),
      ];
      for (const key of ordered) {
        const newValue = key === layer ? turningOn : false;
        setterMap[key](newValue);
        dispatchMapEvent(MAP_EVENTS.LAYER_TOGGLE, {
          layer: key,
          visible: newValue,
        });
      }
    },
    [showAttractions, showBikeResources, showBikeRentals],
  );

  const toggleAttractionLayer = useCallback(
    () => toggleLayer('attractions'),
    [toggleLayer],
  );

  useEffect(() => {
    if (!hasAttractions && showAttractions) toggleAttractionLayer();
  }, [hasAttractions, showAttractions, toggleAttractionLayer]);

  const toggleBikeResourcesLayer = useCallback(
    () => toggleLayer('bikeResources'),
    [toggleLayer],
  );

  const toggleBikeRentalsLayer = useCallback(
    () => toggleLayer('bikeRentals'),
    [toggleLayer],
  );

  // Nationwide OSM bike trails toggle independently of the marker layers
  // (it's a vector line layer, not part of the radio-button marker group).
  // Compute next, set, then dispatch — dispatching inside the setState updater
  // would double-fire under React StrictMode's double-invoked updaters.
  const toggleOsmTrailsLayer = useCallback(() => {
    const next = !showOsmTrails;
    setShowOsmTrails(next);
    dispatchMapEvent(MAP_EVENTS.LAYER_TOGGLE, {
      layer: 'osmTrails',
      visible: next,
    });
  }, [showOsmTrails]);

  // Classified bike-network overlay (Casual mode), independent of the markers.
  const toggleBikeNetworkLayer = useCallback(() => {
    const next = !showBikeNetwork;
    setShowBikeNetwork(next);
    dispatchMapEvent(MAP_EVENTS.LAYER_TOGGLE, {
      layer: 'bikeNetwork',
      visible: next,
    });
  }, [showBikeNetwork]);

  // Embed layer presets: turn on whatever layers the host page requested via
  // `?layers=...`, once, on mount. Sidebar `show*` state flips immediately;
  // the map only picks up LAYER_TOGGLE once it's ready.
  //
  // The sidebar is interactive from first paint but a Mapbox boot can take
  // seconds on a partner's page, so the deferred dispatch reads the CURRENT
  // state rather than replaying the URL: otherwise a layer the visitor
  // switched off while the map was still loading would switch itself back on,
  // leaving the sidebar and the map disagreeing.
  const presetLayersRef = useRef({
    attractions: false,
    bikeResources: false,
    bikeRentals: false,
    bikeNetwork: false,
  });
  presetLayersRef.current = {
    attractions: hasAttractions && showAttractions,
    bikeResources: showBikeResources,
    bikeRentals: showBikeRentals,
    bikeNetwork: showBikeNetwork,
  };

  useEffect(() => {
    if (!isEmbed) return;
    const layers = embedOptions.layers.filter(
      (layer) => layer !== 'attractions' || hasAttractions,
    );
    if (layers.length === 0) return;

    const setterMap: Record<EmbedLayer, () => void> = {
      attractions: () => setShowAttractions(true),
      bikeResources: () => setShowBikeResources(true),
      bikeRentals: () => setShowBikeRentals(true),
      bikeNetwork: () => setShowBikeNetwork(true),
    };
    for (const layer of layers) {
      setterMap[layer]();
      // Seed the ref too: when the map is already ready, onMapReady dispatches
      // synchronously below — before React has re-rendered with the state we
      // just queued, so the ref would still read false.
      presetLayersRef.current[layer] = true;
    }

    const dispatchLayers = () => {
      for (const layer of layers) {
        const visible = presetLayersRef.current[layer];
        dispatchMapEvent(MAP_EVENTS.LAYER_TOGGLE, { layer, visible });
      }
    };

    return onMapReady(dispatchLayers);
    // Runs once on mount only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Function to center map on a specific location
  const centerOnLocation = useCallback(
    (location: LocationProps) => {
      // Dispatch event for map to center and show pin
      dispatchMapEvent(MAP_EVENTS.CENTER_LOCATION, { location });
      closeOnMobile();
    },
    [closeOnMobile],
  );

  // The Casual / MTB switch (or the embed's fixed label) heads both the
  // desktop drawer and the phone sheet, where it is also the peek.
  const sectionHeader = (className: string) =>
    isEmbed ? (
      /* The host fixes the embed mode, so a compact label replaces tabs. */
      <div className={className}>
        <span className={cn('text-sm font-medium', SIDEBAR_COLORS.label)}>
          {siteConfig.name} ·{' '}
          {embedOptions.mode === 'mtb' ? 'MTB routes' : 'Casual routes'}
        </span>
      </div>
    ) : (
      /* Casual / MTB toggle in header */
      <div className={cn(className, 'justify-center')}>
        <div
          className={cn(
            'flex rounded-full p-1 w-full border',
            SIDEBAR_COLORS.tabList,
          )}
        >
          {hasRoutesSection && (
            <button
              type="button"
              aria-pressed={activeSection === 'routes'}
              className={cn(
                'flex-1 py-1.5 px-4 text-sm font-medium rounded-full transition-colors',
                activeSection === 'routes'
                  ? SIDEBAR_COLORS.selectedTab
                  : SIDEBAR_COLORS.unselectedTab,
              )}
              onClick={() => selectTab('routes')}
            >
              Casual
            </button>
          )}
          <button
            type="button"
            aria-pressed={activeSection === 'trails'}
            className={cn(
              'flex-1 py-1.5 px-4 text-sm font-medium rounded-full transition-colors',
              activeSection === 'trails'
                ? SIDEBAR_COLORS.selectedTab
                : SIDEBAR_COLORS.unselectedTab,
            )}
            onClick={() => selectTab('trails')}
          >
            MTB
          </button>
        </div>
      </div>
    );

  // The lists don't depend on whether the menu is open, so opening and
  // closing it (a sheet snap on a phone) re-renders none of them.
  const sections = useMemo(
    () => (
      <div
        className={cn(
          'px-4 pt-2',
          // A phone sheet pads its own bottom for the home indicator.
          isPhone ? 'pb-4' : 'pb-[calc(1rem+var(--safe-bottom))]',
        )}
      >
        {visibleSection === 'routes' && (
          <>
            <BikeRoutes
              selectedRoute={selectedRoute}
              onRouteSelect={handleRouteSelect}
              showAllRoutes={isEmbed}
            />

            {bikeNetworkUrl && (
              <BikeNetworkLayer
                isActive={showBikeNetwork}
                onToggle={toggleBikeNetworkLayer}
              />
            )}

            <MapLayers
              hasAttractions={hasAttractions}
              showAttractions={showAttractions}
              showBikeResources={showBikeResources}
              showBikeRentals={showBikeRentals}
              onToggleAttractions={toggleAttractionLayer}
              onToggleBikeResources={toggleBikeResourcesLayer}
              onToggleBikeRentals={toggleBikeRentalsLayer}
            />

            <AttractionsList
              attractions={attractions}
              show={showAttractions}
              onCenterLocation={centerOnLocation}
            />

            <BikeResourcesList
              show={showBikeResources}
              onCenterLocation={centerOnLocation}
            />

            <BikeRentalList
              show={showBikeRentals}
              onCenterLocation={centerOnLocation}
            />
          </>
        )}

        {visibleSection === 'trails' && (
          <>
            <MapLayersSection>
              <ToggleRow
                icon={faMountain}
                label="Nationwide trails"
                isActive={showOsmTrails}
                onToggle={toggleOsmTrailsLayer}
              />
            </MapLayersSection>

            {getMountainBikeTrails().length > 0 && (
              <MountainBikeTrails
                selectedTrail={selectedTrail}
                onTrailSelect={handleTrailSelect}
                onAreaSelect={handleAreaSelect}
              />
            )}
          </>
        )}

        {!isEmbed && <InformationSection />}
      </div>
    ),
    [
      attractions,
      centerOnLocation,
      handleAreaSelect,
      handleRouteSelect,
      handleTrailSelect,
      hasAttractions,
      isEmbed,
      isPhone,
      selectedRoute,
      selectedTrail,
      showAttractions,
      showBikeNetwork,
      showBikeRentals,
      showBikeResources,
      showOsmTrails,
      toggleAttractionLayer,
      toggleBikeNetworkLayer,
      toggleBikeRentalsLayer,
      toggleBikeResourcesLayer,
      toggleOsmTrailsLayer,
      visibleSection,
    ],
  );

  return (
    <>
      {children}

      {/* Keep the toggle above the sidebar as it slides closed. */}
      <div
        className={cn(
          'fixed left-[calc(1rem+var(--safe-left))] top-[calc(1rem+var(--safe-top))]',
          ridesPanelOpen ? 'z-900' : 'z-960',
        )}
      >
        <button
          ref={toggleButtonRef}
          onClick={toggle}
          className={TOGGLE_BTN_CLASS}
          type="button"
          aria-label={isOpen ? 'Close map menu' : 'Open map menu'}
          aria-expanded={isOpen}
          aria-controls={sidebarId}
        >
          <FontAwesomeIcon
            icon={isOpen ? faTimes : faLayerGroup}
            className={TOGGLE_ICON_CLASS}
          />
        </button>
      </div>

      {isPhone ? (
        <div ref={sidebarRef} className="contents">
          <BottomSheet
            id={sidebarId}
            label="Map menu"
            isOpen={bottomSheetFor(layout) === 'menu'}
            snap={isOpen ? openSnap : 'peek'}
            snapPoints={MENU_SNAPS}
            onSnap={handleSheetSnap}
            header={sectionHeader(phoneHeaderClass)}
            className={SIDEBAR_SURFACE_CLASS}
            returnFocusRef={toggleButtonRef}
          >
            {sections}
          </BottomSheet>
        </div>
      ) : (
        /* Sidebar - always in DOM but transforms off-screen when closed */
        <div
          id={sidebarId}
          ref={sidebarRef}
          inert={!isOpen}
          className={cn(
            SIDEBAR_THEME_CLASS,
            isOpen ? 'translate-x-0' : '-translate-x-full',
          )}
        >
          {sectionHeader(sidebarHeaderClass)}

          <div
            className={cn(
              'overflow-y-auto flex-1 min-h-0',
              SIDEBAR_COLORS.contentBorder,
            )}
          >
            {sections}
          </div>
        </div>
      )}
    </>
  );
}

const MENU_SNAPS: readonly SheetSnap[] = ['peek', 'half', 'full'];

const phoneHeaderClass = cn('flex items-center px-4 pb-3 pt-1');

const sidebarHeaderClass = cn(
  'flex items-center py-[17px] px-4 pl-[68px] pb-3 border-b pt-[calc(17px+var(--safe-top))]',
  SIDEBAR_COLORS.header,
);
