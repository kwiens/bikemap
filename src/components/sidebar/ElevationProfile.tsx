'use client';

import React, {
  type ReactNode,
  useState,
  useEffect,
  useId,
  useCallback,
  useMemo,
  useRef,
} from 'react';
import type { CityId } from '@/data/cities/types';
import type { ElevationProfile as ElevationProfileData } from '@/data/geo_data';
import { getMountainBikeTrails } from '@/data/trail-source';
import { slugForTrail } from '@/data/mountain-bike-trails';
import { slugify } from '@/utils/string';
import {
  elevationProfileBreaks,
  layoutElevationChart,
  parseElevationProfile,
  type ElevationChartLayout,
} from '@/utils/elevation-profile';
import { buildProfileGpx } from '@/utils/gpx';
import { MAP_EVENTS, dispatchMapEvent } from '@/events';
import { useMapEvent } from '@/hooks/useMapEvent';
import {
  bottomSheetFor,
  setProfileShown,
  setRidesPanelOpen,
  useLayout,
} from '@/hooks/useLayout';
import { useIsPhone } from '@/hooks/useIsPhone';
import { BottomSheet, type SheetSnap } from '@/components/sheet/BottomSheet';
import { replaceUrl } from '@/components/sheet/sheet-history';
import { useMapSelection } from '@/components/map-selection';
import { usePlatform } from '@/platform/context';
import type { ExportFile } from '@/platform/types';
import { rideToElevationProfile } from '@/utils/ride-stats';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import {
  faChevronDown,
  faChevronUp,
  faDownload,
  faShareAlt,
  faChartArea,
  faTimes,
} from '@fortawesome/free-solid-svg-icons';
import { cn } from '@/lib/utils';
import { activeCityId } from '@/config/map.config';
import { elevationProfileUrls } from '@/utils/offline-copies';
import { TOGGLE_BTN_CLASS, TOGGLE_ICON_CLASS } from '@/components/styles';
const CHART_HEIGHT = 100;
const CHART_PADDING_TOP = 4;
const CHART_PADDING_BOTTOM = 4;
const PLOT_HEIGHT = CHART_HEIGHT - CHART_PADDING_TOP - CHART_PADDING_BOTTOM;

const GRADE_YELLOW = 12;
const GRADE_RED = 25;

/**
 * One profile fetch. Rejects on a non-200 — a trail with no stored profile is
 * a 404, which the caller treats as "no chart" rather than an error.
 */
async function fetchProfile(
  url: string,
  signal: AbortSignal,
): Promise<ElevationProfileData> {
  const response = await fetch(url, { signal });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }
  const profile = parseElevationProfile(await response.json());
  if (!profile) throw new Error('Invalid elevation profile');
  return profile;
}

/**
 * A trail's profile: the database first, the checked-in file second.
 *
 * The stored profile wins whenever there is one. It is remeasured every time a
 * trail is saved, so it is the copy that agrees with the distance and climb the
 * sidebar shows; a static file cannot update itself and would keep drawing an
 * old line beside new numbers.
 *
 * The files are still the only source for a trail whose database row has no
 * measured profile, and a deployment with no DATABASE_URL has no rows at all,
 * so a miss falls through to
 * `/data/elevation/<city>/<slug>.json` rather than leaving the pane blank.
 *
 * An abort is not a miss: it means the selection changed, and refetching the
 * file for a trail nobody is looking at any more would be pointless.
 */
export async function loadProfile(
  slug: string,
  city: CityId,
  signal: AbortSignal,
): Promise<ElevationProfileData> {
  const urls = elevationProfileUrls(slug, city);
  try {
    return await fetchProfile(urls.database, signal);
  } catch (error) {
    if (
      signal.aborted ||
      (error instanceof Error && error.name === 'AbortError')
    ) {
      throw error;
    }
    return fetchProfile(urls.file, signal);
  }
}

function findCuratedTrail(trailName: string) {
  return getMountainBikeTrails().find((item) => item.trailName === trailName);
}

function profileSlug(trailName: string): string {
  const trail = findCuratedTrail(trailName);
  return trail ? slugForTrail(trail) : slugify(trailName);
}

/**
 * The name riders see for a curated trail — the same one the sidebar lists.
 *
 * A curated trail is selected by `trailName`, its stable key, but labelled by
 * `displayName`. Renaming a saved trail in the admin changes only `trailName`,
 * so titling the pane by the key put two names for one trail on screen.
 */
function curatedDisplayName(trailName: string): string {
  return findCuratedTrail(trailName)?.displayName || trailName;
}

/**
 * Maximum color stops per chart.
 *
 * Long profiles were previously reduced to 200 stops, which flattened short
 * pitches. Six hundred preserves much more of that detail while keeping the
 * memoized SVG gradient reasonably small.
 */
const MAX_GRADIENT_STOPS = 600;

/**
 * Samples on either side of a point included in its smoothed grade.
 *
 * Terrain elevation needs some smoothing, but the old five-sample window hid
 * short, steep sections. A three-sample window keeps those sections visible.
 */
const GRADE_SMOOTHING_WINDOW = 1;

const CHART_SVG_CLASS =
  'w-full h-[15vh] min-h-[80px] max-h-[160px] cursor-crosshair rounded touch-none';
const PANE_CONTROL_CLASS =
  'inline-flex min-h-12 min-w-12 shrink-0 cursor-pointer items-center justify-center gap-2 rounded-lg px-3 text-sm font-semibold text-gray-700 hover:bg-gray-100';
const PANE_ACTION_CLASS =
  'flex min-h-12 w-full cursor-pointer items-center gap-3 rounded-lg border border-gray-200 bg-gray-50 px-3 py-2.5 text-left text-sm font-medium text-gray-800 hover:bg-gray-100 active:bg-gray-200';

export function gradeToColor(grade: number): string {
  const g = Math.min(Math.abs(grade), GRADE_RED);
  if (g <= GRADE_YELLOW) {
    const t = g / GRADE_YELLOW;
    const r = Math.round(34 + t * (234 - 34));
    const green = Math.round(197 + t * (179 - 197));
    const b = Math.round(94 + t * (8 - 94));
    return `rgb(${r},${green},${b})`;
  }
  const t = (g - GRADE_YELLOW) / (GRADE_RED - GRADE_YELLOW);
  const r = Math.round(234 + t * (239 - 234));
  const green = Math.round(179 - t * 179);
  const b = Math.round(8 + t * (68 - 8));
  return `rgb(${r},${green},${b})`;
}

/** Format signed grade for the hover readout. */
export function formatGrade(grade: number | undefined): string {
  if (grade === undefined || !Number.isFinite(grade)) {
    return '—';
  }
  if (Math.abs(grade) < 0.05) {
    return '0.0%';
  }
  return `${grade > 0 ? '+' : '\u2212'}${Math.abs(grade).toFixed(1)}%`;
}

/** Percent grade at each point, smoothed. Positive is uphill. */
export function computeGrades(
  points: [number, number, number, number][],
  gapDetails: ElevationProfileData['geometryGapDetails'] = [],
): number[] {
  if (points.length < 2) return points.map(() => 0);

  const segmentStarts = elevationProfileBreaks(points, gapDetails);
  const rises: number[] = [0];
  const runs: number[] = [0];
  for (let i = 1; i < points.length; i++) {
    const previous = points[i - 1];
    const current = points[i];
    const run = current[0] - previous[0];
    const rise = current[1] - previous[1];
    runs.push(run > 0 ? run : 0);
    rises.push(run > 0 ? rise : 0);
  }

  const smoothed = points.map(() => 0);
  let segmentStart = 0;
  for (let segmentEnd = 1; segmentEnd <= points.length; segmentEnd++) {
    if (segmentEnd < points.length && !segmentStarts.has(segmentEnd)) {
      continue;
    }

    for (let i = segmentStart; i < segmentEnd; i++) {
      let totalRise = 0;
      let totalRun = 0;
      for (
        let j = Math.max(segmentStart + 1, i - GRADE_SMOOTHING_WINDOW);
        j <= Math.min(segmentEnd - 1, i + GRADE_SMOOTHING_WINDOW);
        j++
      ) {
        totalRise += rises[j];
        totalRun += runs[j];
      }
      smoothed[i] = totalRun > 0 ? (totalRise / totalRun) * 100 : 0;
    }
    segmentStart = segmentEnd;
  }

  return smoothed;
}

// Force strictly increasing offsets. Consecutive profile points can share a
// distance (multi-segment trails repeat distance at a seam), which would yield
// duplicate gradient offsets — invalid as React keys and pointless zero-width
// stops. Nudging duplicates up by a hair keeps the seam's hard color edge while
// making every offset unique.
function uniqueOffsets(
  stops: { offset: number; color: string }[],
): { offset: number; color: string }[] {
  let prev = -1;
  for (const s of stops) {
    if (s.offset <= prev) s.offset = prev + 1e-6;
    prev = s.offset;
  }
  return stops;
}

export function downsampleStops(
  pointX: number[],
  colors: string[],
  width: number,
): { offset: number; color: string }[] {
  if (pointX.length <= MAX_GRADIENT_STOPS) {
    return uniqueOffsets(
      colors.map((color, i) => ({
        offset: width > 0 ? pointX[i] / width : 0,
        color,
      })),
    );
  }
  const step = (pointX.length - 1) / (MAX_GRADIENT_STOPS - 1);
  const stops: { offset: number; color: string }[] = [];
  for (let i = 0; i < MAX_GRADIENT_STOPS; i++) {
    const idx = Math.round(i * step);
    stops.push({
      offset: width > 0 ? pointX[idx] / width : 0,
      color: colors[idx],
    });
  }
  return uniqueOffsets(stops);
}

// Profile data cache to avoid refetching on revisit
const profileCache = new Map<string, ElevationProfileData>();

/**
 * `name` is the title the pane shows, not `profile.trail`: a stored profile
 * carries the trail's `trailName` key, which stops matching what riders see
 * once a curator renames the trail.
 */
function gpxExport(profile: ElevationProfileData, name: string): ExportFile {
  return {
    filename: `${slugify(name)}.gpx`,
    mimeType: 'application/gpx+xml',
    content: buildProfileGpx(
      name,
      profile.profile,
      profile.geometryGapDetails,
      profile.branches,
    ),
  };
}

// Find the closest profile point to a given lng/lat using squared Euclidean distance
// (with latitude correction for longitude scaling)
export function findClosestProfileIndex(
  points: [number, number, number, number][],
  lng: number,
  lat: number,
): number | null {
  if (points.length === 0) return null;

  // Approximate longitude scaling at this latitude
  const cosLat = Math.cos((lat * Math.PI) / 180);
  let bestIdx = 0;
  let bestDist = Number.POSITIVE_INFINITY;

  for (let i = 0; i < points.length; i++) {
    const dlng = (points[i][2] - lng) * cosLat;
    const dlat = points[i][3] - lat;
    const d = dlng * dlng + dlat * dlat;
    if (d < bestDist) {
      bestDist = d;
      bestIdx = i;
    }
  }

  // Only show if within ~500 meters (~0.005 degrees)
  if (bestDist > 0.005 * 0.005) return null;

  return bestIdx;
}

function trailSelectionUrl(name?: string): string {
  const url = new URL(window.location.href);
  url.searchParams.delete('route');
  url.searchParams.delete('trail');
  if (name) url.searchParams.set('trail', profileSlug(name));
  return `${url.pathname}${url.search}${url.hash}`;
}

export function ElevationProfile() {
  // Which side panels are open decides where the pane sits (and, on a
  // phone, whether it shows at all).
  const layout = useLayout();
  const { sidebarOpen, ridesPanelOpen } = layout;
  const isPhone = useIsPhone();
  const { share } = usePlatform();
  const selection = useMapSelection();
  const curatedTrail = selection?.kind === 'trail' ? selection.trailName : null;
  const ride = selection?.kind === 'ride' ? selection.ride : null;
  const [loadedTrail, setLoadedTrail] = useState<{
    name: string;
    profile: ElevationProfileData;
  } | null>(null);
  const rideProfile = useMemo(
    () => (ride ? rideToElevationProfile(ride) : null),
    [ride],
  );
  const liveProfile =
    selection?.kind === 'osm'
      ? selection.profile
      : curatedTrail && loadedTrail?.name === curatedTrail
        ? loadedTrail.profile
        : rideProfile;
  const liveTrailName = curatedTrail ?? ride?.name ?? liveProfile?.trail;
  // OSM ways and rides have only one name; a curated trail shows its own.
  const liveTrailLabel = curatedTrail
    ? curatedDisplayName(curatedTrail)
    : liveTrailName;
  const isShowingLive =
    !!liveTrailName && !!liveProfile && liveProfile.profile.length >= 2;
  // A phone sheet slides away after its selection is cleared, so it keeps
  // drawing the last profile it showed until it is off the screen.
  const [lastShown, setLastShown] = useState<ShownProfile | null>(null);
  if (
    isShowingLive &&
    (lastShown?.profile !== liveProfile ||
      lastShown.trailName !== liveTrailName ||
      lastShown.trailLabel !== liveTrailLabel)
  ) {
    setLastShown({
      profile: liveProfile,
      trailName: liveTrailName,
      trailLabel: liveTrailLabel,
    });
  }
  const shown = isShowingLive
    ? {
        profile: liveProfile,
        trailName: liveTrailName,
        trailLabel: liveTrailLabel,
      }
    : isPhone
      ? lastShown
      : {
          profile: liveProfile,
          trailName: liveTrailName,
          trailLabel: liveTrailLabel,
        };
  const profile = shown?.profile;
  const trailName = shown?.trailName;
  const trailLabel = shown?.trailLabel;
  const [hover, setHover] = useState<number | string | null>(null);
  const hoverIndex = typeof hover === 'number' ? hover : null;
  const [locationIndex, setLocationIndex] = useState<number | null>(null);
  const [chartWidth, setChartWidth] = useState(800);
  const svgRef = useRef<SVGSVGElement>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [isShowingActions, setIsShowingActions] = useState(false);
  // How far the phone sheet is open: fitted to the chart on each selection.
  const [sheetSnap, setSheetSnap] = useState<SheetSnap>('fit');
  const hasTrailInUrl = useRef(false);

  useEffect(() => {
    if (curatedTrail || hasTrailInUrl.current) {
      replaceUrl(trailSelectionUrl(curatedTrail ?? undefined));
      hasTrailInUrl.current = Boolean(curatedTrail);
    }
  }, [curatedTrail]);

  // On a phone a swipe down is the ordinary way to put the profile away, so
  // the next selection brings it back. The desktop pane's × stays put, as it
  // always has.
  const isPhoneRef = useRef(isPhone);
  isPhoneRef.current = isPhone;
  useEffect(() => {
    setIsShowingActions(false);
    setSheetSnap('fit');
    if (isPhoneRef.current) setCollapsed(false);
    setHover(null);
    setLocationIndex(null);
    dispatchMapEvent(MAP_EVENTS.ELEVATION_HOVER, { lng: null, lat: null });
  }, [selection]);

  // Follow the rider along the displayed profile.
  useMapEvent(MAP_EVENTS.LOCATION_UPDATE, ({ lng, lat }) => {
    const idx = profile
      ? findClosestProfileIndex(profile.profile, lng, lat)
      : null;
    setLocationIndex((prev) => (prev === idx ? prev : idx));
  });

  useEffect(() => {
    if (!curatedTrail) return;
    const cached = profileCache.get(curatedTrail);
    if (cached) {
      setLoadedTrail({ name: curatedTrail, profile: cached });
      return;
    }

    const controller = new AbortController();
    loadProfile(profileSlug(curatedTrail), activeCityId, controller.signal)
      .then((data) => {
        if (controller.signal.aborted) return;
        profileCache.set(curatedTrail, data);
        setLoadedTrail({ name: curatedTrail, profile: data });
      })
      .catch(() => {});
    return () => controller.abort();
  }, [curatedTrail]);

  // Measure chart width via ResizeObserver
  useEffect(() => {
    const el = svgRef.current;
    if (!el) return;

    const observer = new ResizeObserver((entries) => {
      const w = Math.round(entries[0].contentRect.width);
      if (w > 0) setChartWidth(w);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [profile, isShowingActions, collapsed]);

  const chart = useMemo(
    () =>
      layoutElevationChart(
        profile?.profile ?? [],
        chartWidth,
        profile?.geometryGapDetails,
      ),
    [profile, chartWidth],
  );

  const updateHoverFromX = useCallback(
    (clientX: number, rect: DOMRect) => {
      if (!profile || !chart.pointX.length || rect.width <= 0) return;
      const fraction = Math.max(
        0,
        Math.min(1, (clientX - rect.left) / rect.width),
      );
      const x = fraction * chartWidth;
      const gap = chart.breaks.find(({ left, right }) => x > left && x < right);
      if (gap) {
        setHover(gap.label);
        dispatchMapEvent(MAP_EVENTS.ELEVATION_HOVER, { lng: null, lat: null });
        return;
      }

      let lo = 0;
      let hi = chart.pointX.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (chart.pointX[mid] < x) lo = mid + 1;
        else hi = mid;
      }
      setHover(lo);

      const pt = profile.profile[lo];
      dispatchMapEvent(MAP_EVENTS.ELEVATION_HOVER, { lng: pt[2], lat: pt[3] });
    },
    [profile, chart, chartWidth],
  );

  const handleMouseMove = useCallback(
    (e: React.MouseEvent<SVGSVGElement>) => {
      updateHoverFromX(e.clientX, e.currentTarget.getBoundingClientRect());
    },
    [updateHoverFromX],
  );

  const handleTouch = useCallback(
    (e: React.TouchEvent<SVGSVGElement>) => {
      e.preventDefault();
      const touch = e.touches[0];
      updateHoverFromX(touch.clientX, e.currentTarget.getBoundingClientRect());
    },
    [updateHoverFromX],
  );

  const clearHover = useCallback(() => {
    setHover(null);
    dispatchMapEvent(MAP_EVENTS.ELEVATION_HOVER, { lng: null, lat: null });
  }, []);

  const grades = useMemo(
    () =>
      profile ? computeGrades(profile.profile, profile.geometryGapDetails) : [],
    [profile],
  );
  const gradeColors = useMemo(
    () => grades.map((grade) => gradeToColor(grade)),
    [grades],
  );

  const hasProfile = !!trailName && !!profile && profile.profile.length >= 2;

  // On a phone the pane shares the bottom of the screen with the map menu.
  const isPaneShown = isShowingLive && !collapsed;
  useEffect(() => {
    setProfileShown(isPaneShown);
  }, [isPaneShown]);
  useEffect(() => () => setProfileShown(false), []);

  const collapse = useCallback(() => {
    clearHover();
    setIsShowingActions(false);
    setCollapsed(true);
  }, [clearHover]);

  const handleSheetSnap = useCallback(
    (snap: SheetSnap | 'closed') => {
      if (snap === 'closed') collapse();
      else setSheetSnap(snap);
    },
    [collapse],
  );

  const showButton = (
    <button
      onClick={() => {
        setCollapsed(false);
        setSheetSnap('fit');
      }}
      className={cn(TOGGLE_BTN_CLASS, 'min-h-12 min-w-12')}
      type="button"
      title="Show elevation profile"
    >
      <FontAwesomeIcon icon={faChartArea} className={TOGGLE_ICON_CLASS} />
    </button>
  );

  const phoneSheet = (header: ReactNode, body: ReactNode) => (
    <>
      {collapsed && isShowingLive && (
        /* Sits above whichever sheet rests at the bottom of the screen. */
        <div className="fixed bottom-0 left-[calc(1rem+var(--safe-left))] z-600 pointer-events-auto translate-y-[calc(-1*var(--sheet-inset,0px)-12px)] transition-transform duration-300">
          {showButton}
        </div>
      )}
      <BottomSheet
        label="Elevation profile"
        isOpen={isPaneShown && bottomSheetFor(layout) === 'profile'}
        snap={sheetSnap}
        snapPoints={PROFILE_SNAPS}
        onSnap={handleSheetSnap}
        isDismissible
        className="bg-white"
        header={header}
      >
        {body}
      </BottomSheet>
    </>
  );

  if (!hasProfile || !profile) return isPhone ? phoneSheet(null, null) : null;

  const points = profile.profile;
  const title = trailLabel ?? profile.trail;

  // Mountain icon toggle button (visible when collapsed)
  if (collapsed && !isPhone) {
    return (
      <div
        className={cn(
          'fixed bottom-[calc(60px+var(--safe-bottom))] z-600 pointer-events-auto',
          sidebarOpen
            ? 'left-[calc(296px+var(--safe-left))] max-md:left-[calc(1rem+var(--safe-left))]'
            : 'left-[calc(1rem+var(--safe-left))]',
        )}
      >
        {showButton}
      </div>
    );
  }

  const paneHeader = (
    <div className="mb-1 flex items-center gap-1">
      <div className="min-w-0 flex-1">
        {ride ? (
          <button
            type="button"
            onClick={() => setRidesPanelOpen(true)}
            className="block min-h-12 max-w-full cursor-pointer truncate text-left text-sm font-semibold text-blue-600 hover:text-blue-700 hover:underline"
          >
            {title}
          </button>
        ) : (
          <span className="block truncate text-sm font-semibold text-gray-800">
            {title}
          </span>
        )}
        {!isShowingActions && (
          <div className="flex flex-wrap gap-x-3 text-xs text-gray-600">
            {/* Headline mileage: profile.distance, which carries the
                authoritative total (precomputed OSM stats, curated JSON,
                accuracy-filtered ride stats) and can differ from the
                tile-simplified chart geometry's sum (the chart subcomponents
                derive their own x-axis normalizer from the points). */}
            <span>{(profile.distance / 5280).toFixed(1)} mi</span>
            <span>
              +{Math.round(profile.gain).toLocaleString()} ft climbing
            </span>
          </div>
        )}
      </div>
      <button
        className={cn(PANE_CONTROL_CLASS, 'bg-gray-50')}
        onClick={() => {
          clearHover();
          setIsShowingActions(!isShowingActions);
        }}
        type="button"
      >
        <FontAwesomeIcon
          aria-hidden="true"
          icon={isShowingActions ? faChevronDown : faChevronUp}
        />
        {isShowingActions ? 'Profile' : 'Actions'}
      </button>
      <button
        aria-label="Hide elevation pane"
        className={cn(PANE_CONTROL_CLASS, 'px-0 text-xl')}
        onClick={collapse}
        type="button"
      >
        <FontAwesomeIcon aria-hidden="true" icon={faTimes} />
      </button>
    </div>
  );

  const paneBody = (
    <>
      {isShowingActions && (
        <div className="grid grid-cols-1 gap-2 py-2 min-[360px]:grid-cols-2">
          <button
            type="button"
            className={PANE_ACTION_CLASS}
            onClick={async () => {
              const outcome = await share.shareLink(window.location.href);
              if (outcome === 'copied') {
                dispatchMapEvent(MAP_EVENTS.TOAST, { message: 'Link copied' });
              } else if (outcome === 'failed') {
                dispatchMapEvent(MAP_EVENTS.TOAST, {
                  message: 'Could not share link',
                });
              }
            }}
          >
            <FontAwesomeIcon aria-hidden="true" icon={faShareAlt} />
            Share link
          </button>
          <button
            type="button"
            className={PANE_ACTION_CLASS}
            onClick={async () => {
              if (
                (await share.exportFile(gpxExport(profile, title))) === 'failed'
              ) {
                dispatchMapEvent(MAP_EVENTS.TOAST, {
                  message: 'Could not export GPX',
                });
              }
            }}
          >
            <FontAwesomeIcon aria-hidden="true" icon={faDownload} />
            Download GPX
          </button>
        </div>
      )}

      {!isShowingActions && profile.osm && (
        <div className="flex items-center gap-2 text-[10px] text-gray-500 mb-1 -mt-0.5">
          <span className="truncate capitalize">
            {[
              profile.osm.difficulty,
              profile.osm.type,
              profile.osm.surface,
              profile.osm.bikes && `Bikes: ${profile.osm.bikes}`,
            ]
              .filter(Boolean)
              .join(' · ')}
          </span>
          {profile.osm.url && (
            <a
              href={profile.osm.url}
              target="_blank"
              rel="noopener noreferrer"
              className="ml-auto shrink-0 text-blue-600 hover:underline"
            >
              OSM ↗
            </a>
          )}
        </div>
      )}

      {!isShowingActions && (
        <div className="flex relative">
          <div className="flex flex-col justify-between py-0.5 shrink-0 w-[42px]">
            <span className="text-[9px] text-gray-400 text-right pr-1 leading-none">
              {Math.round(profile.max).toLocaleString()} ft
            </span>
            <span className="text-[9px] text-gray-400 text-right pr-1 leading-none">
              {Math.round(profile.min).toLocaleString()} ft
            </span>
          </div>

          {/* Scrubbing the chart never drags a phone sheet. */}
          <div className="relative flex-1" data-sheet-no-drag="">
            <ElevationSvg
              points={points}
              gradeColors={gradeColors}
              profile={profile}
              trailLabel={title}
              chart={chart}
              chartWidth={chartWidth}
              svgRef={svgRef}
              onMouseMove={handleMouseMove}
              onMouseLeave={clearHover}
              onTouchStart={handleTouch}
              onTouchMove={handleTouch}
              onTouchEnd={clearHover}
            />
            {locationIndex !== null && (
              <LocationIndicator
                points={points}
                profile={profile}
                chart={chart}
                chartWidth={chartWidth}
                locationIndex={locationIndex}
              />
            )}
            {hoverIndex !== null && (
              <HoverIndicator
                points={points}
                gradeColors={gradeColors}
                profile={profile}
                chart={chart}
                chartWidth={chartWidth}
                hoverIndex={hoverIndex}
              />
            )}
          </div>
        </div>
      )}

      {!isShowingActions && (
        <div className="text-[11px] text-gray-600 text-center py-0.5 min-h-4">
          {hoverIndex !== null ? (
            <>
              {`${(points[hoverIndex][0] / 5280).toFixed(2)} mi \u00B7 ${Math.round(points[hoverIndex][1]).toLocaleString()} ft \u00B7 `}
              <span className="inline-flex items-center gap-1 text-gray-700">
                <span
                  aria-hidden="true"
                  className="inline-block h-2 w-2 rounded-full border border-black/10"
                  style={{ backgroundColor: gradeColors[hoverIndex] }}
                />
                {formatGrade(grades[hoverIndex])}
              </span>
            </>
          ) : (
            (hover ?? '\u00A0')
          )}
        </div>
      )}
    </>
  );

  if (isPhone) {
    return phoneSheet(
      <div className="px-3 pb-1">{paneHeader}</div>,
      <div className="px-3 pb-2">{paneBody}</div>,
    );
  }

  return (
    <div
      className={cn(
        'fixed bottom-[calc(1rem+var(--safe-bottom))] right-[calc(1rem+var(--safe-right))] max-h-[calc(100dvh-6rem-var(--safe-bottom))] overflow-y-auto overscroll-contain bg-white rounded-lg shadow-[0_2px_12px_rgba(0,0,0,0.15)] px-4 pt-2.5 pb-1.5 z-600 pointer-events-auto transition-all duration-300',
        'max-md:left-[calc(0.5rem+var(--safe-left))] max-md:right-[calc(0.5rem+var(--safe-right))] max-md:bottom-[max(60px,env(safe-area-inset-bottom),calc(60px+var(--safe-bottom)))] max-md:px-3 max-md:pt-2 max-md:pb-2',
        sidebarOpen
          ? 'left-[calc(296px+var(--safe-left))] max-md:hidden'
          : 'left-[calc(1rem+var(--safe-left))]',
        ridesPanelOpen && 'right-[calc(296px+var(--safe-right))]',
      )}
    >
      {paneHeader}
      {paneBody}
    </div>
  );
}

// Memoized SVG — paths and gradients only rebuild when profile/width changes, not on hover
const ElevationSvg = React.memo(function ElevationSvg({
  points,
  gradeColors,
  profile,
  trailLabel,
  chart,
  chartWidth,
  svgRef,
  onMouseMove,
  onMouseLeave,
  onTouchStart,
  onTouchMove,
  onTouchEnd,
}: {
  points: [number, number, number, number][];
  gradeColors: string[];
  profile: ElevationProfileData;
  trailLabel: string;
  chart: ElevationChartLayout;
  chartWidth: number;
  svgRef: React.RefObject<SVGSVGElement | null>;
  onMouseMove: (e: React.MouseEvent<SVGSVGElement>) => void;
  onMouseLeave: () => void;
  onTouchStart: (e: React.TouchEvent<SVGSVGElement>) => void;
  onTouchMove: (e: React.TouchEvent<SVGSVGElement>) => void;
  onTouchEnd: () => void;
}) {
  const descriptionId = useId();
  const yRange = profile.max - profile.min || 1;

  const yScale = (e: number) =>
    CHART_PADDING_TOP +
    PLOT_HEIGHT -
    ((e - profile.min) / yRange) * PLOT_HEIGHT;

  const baseline = CHART_HEIGHT - CHART_PADDING_BOTTOM;
  const segments = chart.ranges.map(([start, end]) => ({
    start,
    end,
    path: points
      .slice(start, end)
      .map(
        (point, index) =>
          `${index === 0 ? 'M' : 'L'}${chart.pointX[start + index].toFixed(1)} ${yScale(point[1]).toFixed(1)}`,
      )
      .join(' '),
  }));
  const linePath = segments.map(({ path }) => path).join(' ');
  const areaPath = segments
    .map(
      ({ start, end, path }) =>
        `${path} L${chart.pointX[end - 1].toFixed(1)} ${baseline} L${chart.pointX[start].toFixed(1)} ${baseline} Z`,
    )
    .join(' ');
  const gradientStops = downsampleStops(chart.pointX, gradeColors, chartWidth);

  return (
    <svg
      viewBox={`0 0 ${chartWidth} ${CHART_HEIGHT}`}
      className={CHART_SVG_CLASS}
      onMouseMove={onMouseMove}
      onMouseLeave={onMouseLeave}
      onTouchStart={onTouchStart}
      onTouchMove={onTouchMove}
      onTouchEnd={onTouchEnd}
      preserveAspectRatio="none"
      ref={svgRef}
      role="img"
      aria-label={`Elevation profile for ${trailLabel}`}
      aria-describedby={chart.breaks.length > 0 ? descriptionId : undefined}
    >
      {chart.breaks.length > 0 && (
        <desc id={descriptionId}>
          {chart.breaks.map(({ label }) => label).join('. ')}
        </desc>
      )}
      <defs>
        <linearGradient
          id="grade-stroke"
          x1="0"
          y1="0"
          x2="1"
          y2="0"
          gradientUnits="objectBoundingBox"
        >
          {gradientStops.map((s) => (
            <stop
              key={s.offset}
              offset={`${(s.offset * 100).toFixed(2)}%`}
              stopColor={s.color}
            />
          ))}
        </linearGradient>
        <linearGradient
          id="grade-fill"
          x1="0"
          y1="0"
          x2="1"
          y2="0"
          gradientUnits="objectBoundingBox"
        >
          {gradientStops.map((s) => (
            <stop
              key={s.offset}
              offset={`${(s.offset * 100).toFixed(2)}%`}
              stopColor={s.color}
              stopOpacity="0.2"
            />
          ))}
        </linearGradient>
      </defs>

      <line
        x1="0"
        y1={CHART_PADDING_TOP}
        x2={chartWidth}
        y2={CHART_PADDING_TOP}
        stroke="#9ca3af"
        strokeWidth="1"
        strokeDasharray="4,4"
        vectorEffect="non-scaling-stroke"
      />

      {chart.breaks.map(({ left, right, label }) => (
        <line
          key={left}
          x1={(left + right) / 2}
          x2={(left + right) / 2}
          y1={CHART_PADDING_TOP}
          y2={baseline}
          stroke="#9ca3af"
          strokeDasharray="2 3"
          vectorEffect="non-scaling-stroke"
        >
          <title>{label}</title>
        </line>
      ))}

      <path d={areaPath} fill="url(#grade-fill)" />
      <path
        d={linePath}
        fill="none"
        stroke="url(#grade-stroke)"
        strokeWidth="3"
        vectorEffect="non-scaling-stroke"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
});

export function profilePointToXY(
  points: [number, number, number, number][],
  index: number,
  profile: ElevationProfileData,
  chartWidth: number,
  chart = layoutElevationChart(points, chartWidth, profile.geometryGapDetails),
): { x: number; y: number } {
  const yRange = profile.max - profile.min || 1;
  return {
    x: chart.pointX[index],
    y:
      CHART_PADDING_TOP +
      PLOT_HEIGHT -
      ((points[index][1] - profile.min) / yRange) * PLOT_HEIGHT,
  };
}

// Lightweight hover overlay — renders on every mouse move without rebuilding paths
function HoverIndicator({
  points,
  gradeColors,
  profile,
  chart,
  chartWidth,
  hoverIndex,
}: {
  points: [number, number, number, number][];
  gradeColors: string[];
  profile: ElevationProfileData;
  chart: ElevationChartLayout;
  chartWidth: number;
  hoverIndex: number;
}) {
  const { x, y } = profilePointToXY(
    points,
    hoverIndex,
    profile,
    chartWidth,
    chart,
  );

  return (
    <svg
      viewBox={`0 0 ${chartWidth} ${CHART_HEIGHT}`}
      className={`${CHART_SVG_CLASS} absolute top-0 left-0 pointer-events-none`}
      preserveAspectRatio="none"
    >
      <line
        x1={x}
        y1={CHART_PADDING_TOP}
        x2={x}
        y2={CHART_HEIGHT - CHART_PADDING_BOTTOM}
        stroke="#6b7280"
        strokeWidth="1"
        strokeDasharray="3,3"
        vectorEffect="non-scaling-stroke"
      />
      <circle
        cx={x}
        cy={y}
        r="4"
        fill={gradeColors[hoverIndex] || '#22c55e'}
        stroke="white"
        strokeWidth="1.5"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}

// Shows the user's current GPS position on the elevation chart
function LocationIndicator({
  points,
  profile,
  chart,
  chartWidth,
  locationIndex,
}: {
  points: [number, number, number, number][];
  profile: ElevationProfileData;
  chart: ElevationChartLayout;
  chartWidth: number;
  locationIndex: number;
}) {
  const { x, y } = profilePointToXY(
    points,
    locationIndex,
    profile,
    chartWidth,
    chart,
  );
  const leftPct = (x / chartWidth) * 100;
  const topPct = (y / CHART_HEIGHT) * 100;

  return (
    <div
      className="absolute w-[18px] h-[18px] rounded-full bg-[#4285F4] border-2 border-white shadow-[0_1px_4px_rgba(0,0,0,0.4)] -translate-x-1/2 -translate-y-1/2 pointer-events-none"
      style={{ left: `${leftPct}%`, top: `${topPct}%` }}
    />
  );
}

const PROFILE_SNAPS: readonly SheetSnap[] = ['peek', 'fit'];

interface ShownProfile {
  profile: ElevationProfileData;
  trailName: string;
  trailLabel: string | undefined;
}
