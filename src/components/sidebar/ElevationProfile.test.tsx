/** @vitest-environment jsdom */

import {
  act,
  fireEvent,
  render as renderReact,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ElevationProfile,
  gradeToColor,
  computeGrades,
  downsampleStops,
  formatGrade,
  findClosestProfileIndex,
  loadProfile,
  profilePointToXY,
} from './ElevationProfile';
import { EmbedProvider } from '@/components/EmbedContext';
import type { ElevationProfile as ElevationProfileData } from '@/data/geo_data';
import type { MountainBikeTrail } from '@/data/mountain-bike-trails';
import {
  getMountainBikeTrails,
  setMountainBikeTrails,
} from '@/data/trail-source';
import { mapSelectionHarness } from '@/test/map-selection';
import { getLayout, initLayout } from '@/hooks/useLayout';
import { PlatformProvider } from '@/platform/context';
import type { ExportFile, PlatformServices } from '@/platform/types';
import { MAP_EVENTS } from '@/events';
import type { RecordedRide } from '@/data/ride';

const loadRideMock = vi.hoisted(() => vi.fn());
vi.mock('@/utils/ride-storage', () => ({ loadRide: loadRideMock }));
import { parseEmbedOptions } from '@/utils/embed';

const selection = mapSelectionHarness();

function render(ui: React.ReactElement) {
  return renderReact(ui, { wrapper: selection.Wrapper });
}

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class ResizeObserver {
      observe() {}
      disconnect() {}
    },
  );
});

describe('gradeToColor', () => {
  it('returns green for grade 0', () => {
    expect(gradeToColor(0)).toBe('rgb(34,197,94)');
  });

  it('returns a yellow-ish color for grade 12', () => {
    const color = gradeToColor(12);
    expect(color).toBe('rgb(234,179,8)');
  });

  it('returns a red-ish color for grade 25', () => {
    const color = gradeToColor(25);
    expect(color).toBe('rgb(239,0,68)');
  });

  it('uses absolute value so negative grades match positive', () => {
    expect(gradeToColor(-12)).toBe(gradeToColor(12));
  });

  it('clamps grades above 25 to the max color', () => {
    expect(gradeToColor(50)).toBe(gradeToColor(25));
  });
});

describe('computeGrades', () => {
  const climb: [number, number, number, number][] = [
    [0, 100, -85, 35],
    [100, 110, -85, 35],
    [200, 120, -85, 35],
    [300, 130, -85, 35],
    [400, 140, -85, 35],
    [500, 150, -85, 35],
  ];

  it('reads a steady grade correctly', () => {
    expect(computeGrades(climb)[3]).toBeCloseTo(10, 5);
  });

  it('signs a descent negative', () => {
    const drop: [number, number, number, number][] = climb.map(
      ([distance, elevation, lng, lat]) => [
        distance,
        200 - elevation,
        lng,
        lat,
      ],
    );

    expect(computeGrades(drop)[3]).toBeCloseTo(-10, 5);
  });

  it('weights uneven samples by their run distance', () => {
    const uneven: [number, number, number, number][] = [
      [0, 100, -85, 35],
      [6, 116, -85, 35],
      [11, 116, -85, 35],
      [90, 111, -85, 35],
      [112, 110, -85, 35],
      [131, 115, -85, 35],
    ];

    expect(computeGrades(uneven)[2]).toBeCloseTo(12.22, 2);
  });

  it('keeps a short pitch visible in the middle of a profile', () => {
    const points: [number, number, number, number][] = [
      [0, 100, -85, 35],
      [100, 100, -85, 35],
      [200, 130, -85, 35],
      [300, 130, -85, 35],
      [400, 130, -85, 35],
    ];

    expect(computeGrades(points)[2]).toBeCloseTo(10, 5);
  });

  it('does not smooth across explicit geometry gaps', () => {
    const gapped: [number, number, number, number][] = [
      [0, 100, -85, 35],
      [100, 110, -85.1, 35],
      [600, 210, -86, 36],
      [700, 200, -86.1, 36],
      [800, 190, -86.2, 36],
    ];
    const gaps = [
      {
        feet: 500,
        from: [-85.1, 35] as [number, number],
        to: [-86, 36] as [number, number],
      },
    ];

    const grades = computeGrades(gapped, gaps);

    expect(grades[1]).toBeCloseTo(10, 5);
    expect(grades[2]).toBeCloseTo(-10, 5);
  });

  it('does not smooth across repeated-distance ride segment breaks', () => {
    const segmentedRide: [number, number, number, number][] = [
      [0, 100, -85, 35],
      [100, 110, -85.1, 35],
      [200, 120, -85.2, 35],
      [200, 200, -86, 36],
      [300, 190, -86.1, 36],
      [400, 180, -86.2, 36],
    ];

    const grades = computeGrades(segmentedRide);

    expect(grades[2]).toBeCloseTo(10, 5);
    expect(grades[3]).toBeCloseTo(-10, 5);
  });

  it('returns one grade per point and handles degenerate profiles', () => {
    expect(computeGrades(climb)).toHaveLength(climb.length);
    expect(computeGrades([[0, 100, -85, 35]])).toEqual([0]);
    expect(computeGrades([])).toEqual([]);
  });
});

describe('formatGrade', () => {
  it('signs climbs and descents', () => {
    expect(formatGrade(8.42)).toBe('+8.4%');
    expect(formatGrade(-8.42)).toBe('−8.4%');
  });

  it('does not add a sign to zero', () => {
    expect(formatGrade(0)).toBe('0.0%');
    expect(formatGrade(0.01)).toBe('0.0%');
  });

  it('degrades instead of displaying an invalid number', () => {
    expect(formatGrade(undefined)).toBe('—');
    expect(formatGrade(Number.NaN)).toBe('—');
  });
});

describe('downsampleStops', () => {
  function makePoints(n: number): [number, number, number, number][] {
    return Array.from({ length: n }, (_, i) => [
      i * 10,
      100 + i,
      -85 + i * 0.001,
      35 + i * 0.001,
    ]) as [number, number, number, number][];
  }

  it('returns all points when count is <= 600', () => {
    const points = makePoints(50);
    const colors = points.map(() => 'rgb(34,197,94)');
    const maxDist = points[points.length - 1][0];
    const stops = downsampleStops(
      points.map(([distance]) => distance),
      colors,
      maxDist,
    );
    expect(stops).toHaveLength(50);
  });

  it('caps the stop count on a profile longer than the cap', () => {
    const points = makePoints(700);
    const colors = points.map(() => 'rgb(34,197,94)');
    const maxDist = points[points.length - 1][0];
    const stops = downsampleStops(
      points.map(([distance]) => distance),
      colors,
      maxDist,
    );
    expect(stops).toHaveLength(600);
  });

  it('first offset is 0 and last is approximately 1', () => {
    const points = makePoints(500);
    const colors = points.map(() => 'rgb(34,197,94)');
    const maxDist = points[points.length - 1][0];
    const stops = downsampleStops(
      points.map(([distance]) => distance),
      colors,
      maxDist,
    );
    expect(stops[0].offset).toBe(0);
    expect(stops[stops.length - 1].offset).toBeCloseTo(1, 2);
  });
});

describe('findClosestProfileIndex', () => {
  const points: [number, number, number, number][] = [
    [0, 100, -85.3, 35.0],
    [100, 110, -85.301, 35.001],
    [200, 120, -85.302, 35.002],
    [300, 130, -85.303, 35.003],
  ];

  it('returns null for empty array', () => {
    expect(findClosestProfileIndex([], -85.3, 35.0)).toBeNull();
  });

  it('returns index of closest point', () => {
    expect(findClosestProfileIndex(points, -85.302, 35.002)).toBe(2);
  });

  it('returns first point when location is at start', () => {
    expect(findClosestProfileIndex(points, -85.3, 35.0)).toBe(0);
  });

  it('returns null when location is too far from trail', () => {
    // ~1 degree away, well beyond 0.002 threshold
    expect(findClosestProfileIndex(points, -86.0, 36.0)).toBeNull();
  });

  it('returns closest even when between two points', () => {
    // Between point 1 and point 2
    const idx = findClosestProfileIndex(points, -85.3015, 35.0015);
    expect(idx).toBe(1);
  });
});

describe('profilePointToXY', () => {
  const points: [number, number, number, number][] = [
    [0, 100, -85.3, 35.0],
    [500, 150, -85.301, 35.001],
    [1000, 200, -85.302, 35.002],
  ];
  const profile: ElevationProfileData = {
    trail: 'Test',
    distance: 1000,
    gain: 100,
    loss: 0,
    min: 100,
    max: 200,
    profile: points,
  };

  it('returns x proportional to distance', () => {
    const { x } = profilePointToXY(points, 0, profile, 800);
    expect(x).toBe(0);

    const { x: xMid } = profilePointToXY(points, 1, profile, 800);
    expect(xMid).toBe(400);

    const { x: xEnd } = profilePointToXY(points, 2, profile, 800);
    expect(xEnd).toBe(800);
  });

  it('returns y inverted (higher elevation = lower y)', () => {
    const { y: yLow } = profilePointToXY(points, 0, profile, 800);
    const { y: yHigh } = profilePointToXY(points, 2, profile, 800);
    expect(yHigh).toBeLessThan(yLow);
  });

  it('handles min === max (yRange defaults to 1)', () => {
    const flatProfile: ElevationProfileData = {
      ...profile,
      min: 100,
      max: 100,
    };
    const { y } = profilePointToXY(points, 0, flatProfile, 800);
    expect(Number.isFinite(y)).toBe(true);
  });
});

describe('loadProfile', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const stored: ElevationProfileData = {
    trail: 'Stored',
    distance: 10,
    gain: 1,
    loss: 1,
    min: 0,
    max: 1,
    profile: [[0, 0, -85.3, 35]],
  };
  const onDisk: ElevationProfileData = { ...stored, trail: 'On disk' };

  function stubFetch(
    responses: Record<string, { ok: boolean; body?: ElevationProfileData }>,
  ) {
    const fetchMock = vi.fn(async (url: string) => {
      const match = Object.entries(responses).find(([prefix]) =>
        url.startsWith(prefix),
      );
      if (!match) throw new Error(`Unexpected fetch: ${url}`);
      return {
        ok: match[1].ok,
        status: match[1].ok ? 200 : 404,
        json: async () => match[1].body,
      };
    });
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }

  it('prefers the stored profile and scopes it to the city', async () => {
    const fetchMock = stubFetch({
      '/api/map/elevation/': { ok: true, body: stored },
      '/data/elevation/': { ok: true, body: onDisk },
    });

    const result = await loadProfile(
      'ridge-trail',
      'bend',
      new AbortController().signal,
    );

    expect(result).toEqual(stored);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(
      '/api/map/elevation/ridge-trail?city=bend',
    );
  });

  it.each(['bend', 'chattanooga'] as const)(
    'falls back to the %s file when nothing is stored',
    async (city) => {
      // Chattanooga's trails are seeded without geometry, so they have no stored
      // profile and only the offline file can draw their chart.
      const fetchMock = stubFetch({
        '/api/map/elevation/': { ok: false },
        [`/data/elevation/${city}/`]: { ok: true, body: onDisk },
      });

      const result = await loadProfile(
        'ridge-trail',
        city,
        new AbortController().signal,
      );

      expect(result).toEqual(onDisk);
      expect(fetchMock.mock.calls[1][0]).toBe(
        `/data/elevation/${city}/ridge-trail.json`,
      );
    },
  );

  it('does not fall back when the selection changed', async () => {
    const abortError = new Error('The operation was aborted.');
    abortError.name = 'AbortError';
    const fetchMock = vi.fn(async () => {
      throw abortError;
    });
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      loadProfile('ridge-trail', 'bend', new AbortController().signal),
    ).rejects.toThrow(/aborted/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('ElevationProfile selection source', () => {
  it('keeps the new selection when an earlier OSM profile finishes', async () => {
    const profile: ElevationProfileData = {
      trail: 'Old OSM trail',
      distance: 100,
      gain: 20,
      loss: 0,
      min: 100,
      max: 120,
      profile: [
        [0, 100, -85.3, 35],
        [100, 120, -85.301, 35.001],
      ],
    };
    let resolveProfile!: (profile: ElevationProfileData) => void;
    const result = new Promise<ElevationProfileData>((resolve) => {
      resolveProfile = resolve;
    });
    render(<ElevationProfile />);
    let pending: Promise<void>;
    act(() => {
      pending = selection.selectOsmTrail(() => result);
    });
    expect(selection.get()).toMatchObject({ kind: 'osm', profile: null });
    selection.select({ kind: 'area', areaName: 'Raccoon Mountain' });
    await act(async () => {
      resolveProfile(profile);
      await pending;
    });
    expect(selection.get()).toEqual({
      kind: 'area',
      areaName: 'Raccoon Mountain',
    });
    expect(screen.queryByText(profile.trail)).toBeNull();
  });

  it('uses readable grade text with a separate color swatch', async () => {
    const profile: ElevationProfileData = {
      trail: 'Test Trail',
      distance: 400,
      gain: 40,
      loss: 0,
      min: 100,
      max: 140,
      profile: [
        [0, 100, -85.3, 35],
        [100, 110, -85.301, 35.001],
        [200, 120, -85.302, 35.002],
        [300, 130, -85.303, 35.003],
        [400, 140, -85.304, 35.004],
      ],
    };

    render(<ElevationProfile />);
    await act(async () => {
      await selection.selectOsmTrail(async () => profile);
    });

    const chart = screen.getByRole('img', {
      name: 'Elevation profile for Test Trail',
    });
    vi.spyOn(chart, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      width: 400,
    } as DOMRect);
    fireEvent.mouseMove(chart, { clientX: 200 });

    const grade = screen.getByText('+10.0%');
    expect(grade).toHaveClass('text-gray-700');
    expect(grade.querySelector('[aria-hidden="true"]')).toHaveStyle({
      backgroundColor: gradeToColor(computeGrades(profile.profile)[2]),
    });
  });

  it('shows a gap label and clears the map hover between chart sections', async () => {
    const profile: ElevationProfileData = {
      trail: 'Disconnected trail',
      distance: 400,
      gain: 0,
      loss: 0,
      min: 100,
      max: 200,
      profile: [
        [0, 100, -85.3, 35],
        [200, 100, -85.301, 35.001],
        [200, 200, -85.305, 35.005],
        [400, 200, -85.306, 35.006],
      ],
      geometryGapDetails: [
        { feet: 620, from: [-85.301, 35.001], to: [-85.305, 35.005] },
      ],
    };
    const hover = vi.fn();
    window.addEventListener(MAP_EVENTS.ELEVATION_HOVER, hover);
    try {
      render(<ElevationProfile />);
      await act(async () => {
        await selection.selectOsmTrail(async () => profile);
      });
      const chart = screen.getByRole('img', {
        name: 'Elevation profile for Disconnected trail',
      });
      vi.spyOn(chart, 'getBoundingClientRect').mockReturnValue({
        left: 0,
        width: 400,
      } as DOMRect);
      fireEvent.mouseMove(chart, { clientX: 200 });
      expect(chart).toHaveAccessibleDescription('620 ft between sections');
      expect(
        screen.getByText('620 ft between sections', { selector: 'div' }),
      ).toBeVisible();
      expect(hover).toHaveBeenLastCalledWith(
        expect.objectContaining({
          detail: { lng: null, lat: null },
        }),
      );

      fireEvent.mouseMove(chart, { clientX: 205 });
      expect(hover).toHaveBeenLastCalledWith(
        expect.objectContaining({
          detail: { lng: -85.306, lat: 35.006 },
        }),
      );
    } finally {
      window.removeEventListener(MAP_EVENTS.ELEVATION_HOVER, hover);
    }
  });

  it('loads a curated profile when an OSM trail with the same name was selected', async () => {
    const osmProfile: ElevationProfileData = {
      trail: 'Big Forest',
      distance: 5280,
      gain: 999,
      loss: 10,
      min: 100,
      max: 200,
      profile: [
        [0, 100, -85.3, 35],
        [100, 110, -85.301, 35.001],
        [200, 120, -85.302, 35.002],
        [300, 130, -85.303, 35.003],
        [400, 140, -85.304, 35.004],
      ],
    };
    const curatedProfile: ElevationProfileData = {
      ...osmProfile,
      gain: 123,
    };
    vi.mocked(fetch)
      .mockResolvedValueOnce({ ok: false, status: 404 } as Response)
      .mockResolvedValue({
        ok: true,
        json: async () => curatedProfile,
      } as Response);

    render(<ElevationProfile />);
    await act(async () => {
      await selection.selectOsmTrail(async () => osmProfile);
    });
    expect(screen.getByText('+999 ft climbing')).toBeInTheDocument();

    selection.select({ kind: 'trail', trailName: 'Big Forest' });

    await waitFor(() => {
      expect(fetch).toHaveBeenCalledWith(
        '/data/elevation/chattanooga/big-forest.json',
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );
      expect(screen.getByText('+123 ft climbing')).toBeInTheDocument();
    });
  });

  it('names a curated trail by its display name in the title and GPX export', async () => {
    // Renaming a saved trail in the admin changes `trailName` alone, so the
    // two routinely differ; the sidebar shows `displayName` and the pane must
    // agree with it.
    const checkedInTrails = getMountainBikeTrails();
    setMountainBikeTrails([
      {
        color: '#16A34A',
        displayName: 'Rider Facing Name',
        icon: {} as MountainBikeTrail['icon'],
        rating: 'easy',
        recArea: 'Label Test Area',
        slug: 'raw-gis-name',
        trailName: 'Raw GIS Name',
      } as MountainBikeTrail,
    ]);
    const stored: ElevationProfileData = {
      trail: 'Raw GIS Name',
      distance: 400,
      gain: 40,
      loss: 0,
      min: 100,
      max: 140,
      profile: [
        [0, 100, -85.3, 35],
        [400, 140, -85.304, 35.004],
      ],
    };
    vi.mocked(fetch).mockResolvedValue({
      ok: true,
      json: async () => stored,
    } as Response);

    const exportFile = vi.fn(
      async (_file: ExportFile) => 'downloaded' as const,
    );
    const services = {
      share: { exportFile },
    } as unknown as PlatformServices;

    try {
      render(
        <PlatformProvider services={services}>
          <ElevationProfile />
        </PlatformProvider>,
      );
      selection.select({ kind: 'trail', trailName: 'Raw GIS Name' });

      expect(await screen.findByText('Rider Facing Name')).toBeInTheDocument();
      expect(screen.queryByText('Raw GIS Name')).not.toBeInTheDocument();
      expect(
        screen.getByRole('img', {
          name: 'Elevation profile for Rider Facing Name',
        }),
      ).toBeInTheDocument();
      expect(fetch).toHaveBeenCalledWith(
        '/api/map/elevation/raw-gis-name?city=chattanooga',
        expect.anything(),
      );

      // The stored profile still says "Raw GIS Name"; the export must not.
      fireEvent.click(screen.getByRole('button', { name: 'Actions' }));
      fireEvent.click(screen.getByRole('button', { name: 'Download GPX' }));
      await waitFor(() => expect(exportFile).toHaveBeenCalledOnce());
      const [file] = exportFile.mock.calls[0];
      expect(file.filename).toBe('rider-facing-name.gpx');
      expect(file.content).toContain('<name>Rider Facing Name</name>');
      expect(file.content).not.toContain('Raw GIS Name');
    } finally {
      setMountainBikeTrails(checkedInTrails);
    }
  });
});

describe('ElevationProfile ride selection', () => {
  const ride: RecordedRide = {
    id: 'ride-1',
    name: 'Morning Ride',
    startTime: 0,
    endTime: 400_000,
    points: Array.from({ length: 6 }, (_, i) => ({
      lng: -85.3 - i * 0.001,
      lat: 35 + i * 0.001,
      altitude: 200 + i * 5,
      timestamp: i * 60_000,
    })),
    stats: {
      distance: 600,
      elapsedTime: 300_000,
      movingTime: 300_000,
      avgSpeed: 2,
      maxSpeed: 3,
      elevationGain: 25,
      elevationLoss: 0,
      elevationMin: 200,
      elevationMax: 225,
    },
    bounds: [-85.305, 35, -85.3, 35.005],
  };

  afterEach(() => {
    loadRideMock.mockReset();
  });

  it('shows a selected ride', async () => {
    initLayout();
    loadRideMock.mockResolvedValue(ride);
    render(<ElevationProfile />);
    await act(async () => {
      await selection.selectRide('ride-1');
    });
    fireEvent.click(screen.getByRole('button', { name: 'Morning Ride' }));
    expect(getLayout().ridesPanelOpen).toBe(true);
    expect(loadRideMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a route replaced it', { kind: 'route', routeId: 'zoo-loop' } as const],
    ['it was deselected', null],
  ])('drops a ride that finishes loading after %s', async (_label, next) => {
    let resolveRide: (value: RecordedRide) => void = () => {};
    loadRideMock.mockReturnValue(
      new Promise<RecordedRide>((resolve) => {
        resolveRide = resolve;
      }),
    );
    render(<ElevationProfile />);
    let pending: Promise<void>;
    await act(async () => {
      pending = selection.selectRide('ride-1');
    });
    await waitFor(() => expect(loadRideMock).toHaveBeenCalledWith('ride-1'));
    selection.select(next);
    await act(async () => {
      resolveRide(ride);
      await pending;
    });
    expect(selection.get()).toEqual(next);
    expect(screen.queryByText('Morning Ride')).toBeNull();
  });

  it('ignores a ride that cannot be read', async () => {
    loadRideMock.mockRejectedValue(new Error('IndexedDB blocked'));
    render(<ElevationProfile />);
    await act(async () => {
      await selection.selectRide('ride-1');
    });
    expect(screen.queryByRole('img')).toBeNull();
    expect(console.error).toHaveBeenCalledWith(
      'Failed to load ride:',
      expect.any(Error),
    );
  });
});

describe('ElevationProfile embed URL state', () => {
  afterEach(() => {
    window.history.replaceState(null, '', '/');
  });

  it('rewrites only the trail and keeps the embed configuration', () => {
    vi.mocked(fetch).mockResolvedValue({ ok: false, status: 404 } as Response);
    window.history.replaceState(
      null,
      '',
      '/embed?mode=mtb&zoom=12&route=riverwalk&trail=old-trail',
    );

    render(
      <EmbedProvider options={parseEmbedOptions(window.location.search)}>
        <ElevationProfile />
      </EmbedProvider>,
    );

    selection.select({ kind: 'trail', trailName: 'Big Forest' });
    expect(window.location.pathname).toBe('/embed');
    expect(
      Object.fromEntries(new URLSearchParams(window.location.search)),
    ).toEqual({ mode: 'mtb', zoom: '12', trail: 'big-forest' });

    selection.select(null);
    expect(window.location.search).toBe('?mode=mtb&zoom=12');
  });
});

describe('ElevationProfile on a phone', () => {
  const profile: ElevationProfileData = {
    trail: 'Phone Trail',
    distance: 400,
    gain: 40,
    loss: 0,
    min: 100,
    max: 140,
    profile: [
      [0, 100, -85.3, 35],
      [200, 120, -85.302, 35.002],
      [400, 140, -85.304, 35.004],
    ],
  };

  beforeEach(() => {
    initLayout({ sidebarOpen: false });
    vi.stubGlobal('innerWidth', 375);
    vi.stubGlobal('innerHeight', 812);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('takes the bottom sheet and hands it back when collapsed', async () => {
    render(<ElevationProfile />);
    const sheet = screen.getByRole('dialog', { name: 'Elevation profile' });
    expect(sheet).toHaveAttribute('inert');
    expect(getLayout().profileShown).toBe(false);

    await act(async () => {
      await selection.selectOsmTrail(async () => profile);
    });
    expect(sheet).not.toHaveAttribute('inert');
    expect(getLayout().profileShown).toBe(true);
    // The chart scrubs; it never drags the sheet.
    expect(
      screen
        .getByRole('img', { name: 'Elevation profile for Phone Trail' })
        .closest('[data-sheet-no-drag]'),
    ).not.toBeNull();

    fireEvent.click(
      screen.getByRole('button', { name: 'Hide elevation pane' }),
    );
    expect(getLayout().profileShown).toBe(false);
    expect(sheet).toHaveAttribute('inert');

    fireEvent.click(screen.getByTitle('Show elevation profile'));
    expect(getLayout().profileShown).toBe(true);
    expect(sheet).not.toHaveAttribute('inert');
  });

  it('comes back for the next selection after a swipe put it away', async () => {
    render(<ElevationProfile />);
    await act(async () => {
      await selection.selectOsmTrail(async () => profile);
    });
    const sheet = screen.getByRole('dialog', { name: 'Elevation profile' });
    // Dismissing from the keyboard takes the same path as a swipe below the
    // peek: fit -> peek -> closed.
    const handle = screen.getByRole('button', {
      name: 'Collapse elevation profile',
    });
    for (let i = 0; i < 2; i += 1) {
      fireEvent.keyDown(handle, { key: 'ArrowDown' });
      await act(async () => {
        await new Promise((resolve) => {
          setTimeout(resolve, 20);
        });
      });
    }
    expect(getLayout().profileShown).toBe(false);
    expect(sheet).toHaveAttribute('inert');

    await act(async () => {
      await selection.selectOsmTrail(async () => ({
        ...profile,
        trail: 'Next Trail',
      }));
    });
    expect(getLayout().profileShown).toBe(true);
    expect(sheet).not.toHaveAttribute('inert');
    expect(screen.getByText('Next Trail')).toBeInTheDocument();
  });

  it('stays down while the map menu is open over it', async () => {
    initLayout({ sidebarOpen: true });
    render(<ElevationProfile />);
    await act(async () => {
      await selection.selectOsmTrail(async () => profile);
    });
    expect(getLayout().profileShown).toBe(true);
    expect(
      screen.getByRole('dialog', { name: 'Elevation profile' }),
    ).toHaveAttribute('inert');
  });
});
