import type * as GeoJSON from 'geojson';
/** @vitest-environment jsdom */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  updateRideLayer,
  geocodeAddress,
  updateRouteOpacity,
  calculateRouteBounds,
  findLocationInArray,
  flyToBounds,
  updateMtnBikeOpacity,
  highlightMtnBikeArea,
  initMtnBikeColors,
  hideStrayStyleLayers,
  removeStrayTrailDataFromStyle,
  removeOverdrawnBasemapImports,
  loadOptimizedMapStyle,
  offlineMapStyle,
  isOfflineMapStyle,
  isShowingOfflineStyle,
  restoreMapStyle,
  waitForMapLoad,
  detectTrailAtPoint,
  toLngLatBounds,
  loadCuratedGeojson,
  refreshMapContent,
  BIKE_ROUTE_SOURCE_ID,
  TRAIL_LAYERS,
  BIKE_ROUTE_LAYER_ID,
  BIKE_ROUTE_CASING_LAYER_ID,
  removeStyleOwnedBikeRoutes,
  queryNearbyLineFeatures,
  ensureOsmTrailsSource,
  ensureInlineRoutes,
  routeLabelLayerId,
  setOsmTrailsVisible,
  OSM_POI_FILTER,
} from './map';
import {
  OSM_BIKE_TRAIL_FILTER,
  OSM_TRAILS_SOURCE_ID,
  OSM_TRAILS_LAYER_ID,
  OSM_TRAILS_CASING_LAYER_ID,
  OSM_TRAILS_HIT_LAYER_ID,
  OSM_POI_LAYER_ID,
} from '@/data/osm-trails';
import type { BikeRoute, MountainBikeTrail } from '@/data/geo_data';
import { MTN_BIKE_LAYER_ID } from '@/data/geo_data';
import { MTN_BIKE_SOURCE_ID } from '@/data/mountain-bike-trails';
import {
  STYLE_OWNED_ROUTE_LAYER_IDS,
  STYLE_OWNED_ROUTE_TILESET_IDS,
  STYLE_STRAY_LAYER_IDS,
  STYLE_STRAY_TILESET_IDS,
} from '@/data/mapbox-style';
import type { IconDefinition } from '@fortawesome/free-solid-svg-icons';
import type mapboxgl from 'mapbox-gl';
import { mapboxProvider } from '@/config/map-provider';

/** Today's provider with a test token (and optionally another style). */
function testProvider(accessToken: string, styleUrl?: string) {
  const provider = mapboxProvider();
  return { ...provider, accessToken, styleUrl: styleUrl ?? provider.styleUrl };
}

describe('Mapbox Geo Integration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('geocodeAddress', () => {
    it('should successfully geocode an address', async () => {
      const mockResponse = {
        features: [
          {
            center: [-85.3097, 35.0456],
            place_name: '100 Main St, Chattanooga, TN 37402',
          },
        ],
      };

      global.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => mockResponse,
      });

      const result = await geocodeAddress(
        '100 Main St, Chattanooga, TN',
        testProvider('test-token'),
      );

      expect(result).toEqual([-85.3097, 35.0456]);
      expect(global.fetch).toHaveBeenCalledWith(
        expect.stringContaining(
          'https://api.mapbox.com/geocoding/v5/mapbox.places/',
        ),
      );
      expect(global.fetch).toHaveBeenCalledWith(
        expect.stringContaining('access_token=test-token'),
      );
    });

    it('should return null when no results found', async () => {
      const mockResponse = {
        features: [],
      };

      global.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => mockResponse,
      });

      const result = await geocodeAddress(
        'NonexistentAddress12345',
        testProvider('test-token'),
      );

      expect(result).toBeNull();
    });

    it('should return null when geocoding request fails', async () => {
      global.fetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 401,
      });

      const result = await geocodeAddress(
        '100 Main St, Chattanooga, TN',
        testProvider('invalid-token'),
      );

      expect(result).toBeNull();
    });

    it('should handle network errors gracefully', async () => {
      global.fetch = vi.fn().mockRejectedValue(new Error('Network error'));

      const result = await geocodeAddress(
        '100 Main St, Chattanooga, TN',
        testProvider('test-token'),
      );

      expect(result).toBeNull();
    });

    it('should properly encode special characters in address', async () => {
      const mockResponse = {
        features: [
          {
            center: [-85.3, 35.0],
          },
        ],
      };

      global.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => mockResponse,
      });

      await geocodeAddress(
        '123 Main St #5, Chattanooga, TN',
        testProvider('test-token'),
      );

      expect(global.fetch).toHaveBeenCalledWith(
        expect.stringContaining(
          encodeURIComponent('123 Main St #5, Chattanooga, TN'),
        ),
      );
    });

    it('should limit results to 1', async () => {
      const mockResponse = {
        features: [{ center: [-85.3, 35.0] }],
      };

      global.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => mockResponse,
      });

      await geocodeAddress('Main St', testProvider('test-token'));

      expect(global.fetch).toHaveBeenCalledWith(
        expect.stringContaining('limit=1'),
      );
    });
  });

  describe('updateRouteOpacity', () => {
    it('updates the shared route layers for the selected route', () => {
      const mockMap = {
        setPaintProperty: vi.fn(),
        getLayer: vi.fn((id: string) =>
          [BIKE_ROUTE_LAYER_ID, BIKE_ROUTE_CASING_LAYER_ID].includes(id)
            ? { id }
            : undefined,
        ),
      } as unknown as mapboxgl.Map;
      const routes: BikeRoute[] = [
        {
          id: 'route1',
          name: 'Route 1',
          color: '#FF0000',
          description: 'Test route',
          icon: {} as IconDefinition,
          defaultWidth: 8,
          opacity: 1,
          distance: 5,
        },
        {
          id: 'route2',
          name: 'Route 2',
          color: '#00FF00',
          description: 'Test route',
          icon: {} as IconDefinition,
          defaultWidth: 6,
          opacity: 1,
          distance: 4,
        },
      ];

      updateRouteOpacity(mockMap, routes, 'route2', {
        selected: 0.8,
        unselected: 0.2,
      });

      expect(mockMap.setPaintProperty).toHaveBeenCalledWith(
        BIKE_ROUTE_LAYER_ID,
        'line-opacity',
        ['case', ['==', ['get', 'id'], 'route2'], 0.8, 0.2],
      );
      expect(mockMap.setPaintProperty).toHaveBeenCalledTimes(3);
    });

    it('should update opacity for selected and unselected routes', () => {
      const mockMap = {
        setPaintProperty: vi.fn(),
        getLayer: vi.fn((id: string) =>
          id === BIKE_ROUTE_LAYER_ID ? undefined : { id },
        ),
      } as unknown as mapboxgl.Map;

      const routes: BikeRoute[] = [
        {
          id: 'route1',
          name: 'Route 1',
          color: '#FF0000',
          description: 'Test route 1',
          icon: {} as IconDefinition,
          defaultWidth: 8,
          opacity: 1.0,
          distance: 5.0,
        },
        {
          id: 'route2',
          name: 'Route 2',
          color: '#00FF00',
          description: 'Test route 2',
          icon: {} as IconDefinition,
          defaultWidth: 8,
          opacity: 1.0,
          distance: 5.0,
        },
        {
          id: 'route3',
          name: 'Route 3',
          color: '#0000FF',
          description: 'Test route 3',
          icon: {} as IconDefinition,
          defaultWidth: 8,
          opacity: 1.0,
          distance: 5.0,
        },
      ];

      updateRouteOpacity(mockMap, routes, 'route2', {
        selected: 0.8,
        unselected: 0.2,
      });

      expect(mockMap.setPaintProperty).toHaveBeenCalledWith(
        'route1',
        'line-opacity',
        0.2,
      );
      expect(mockMap.setPaintProperty).toHaveBeenCalledWith(
        'route1-casing',
        'line-opacity',
        0.16000000000000003,
      );
      expect(mockMap.setPaintProperty).toHaveBeenCalledWith(
        'route1-casing',
        'line-width',
        10,
      );
      expect(mockMap.setPaintProperty).toHaveBeenCalledWith(
        'route2',
        'line-opacity',
        0.8,
      );
      expect(mockMap.setPaintProperty).toHaveBeenCalledWith(
        'route2-casing',
        'line-opacity',
        0.6400000000000001,
      );
      expect(mockMap.setPaintProperty).toHaveBeenCalledWith(
        'route2-casing',
        'line-width',
        12,
      );
      expect(mockMap.setPaintProperty).toHaveBeenCalledWith(
        'route3',
        'line-opacity',
        0.2,
      );
      expect(mockMap.setPaintProperty).toHaveBeenCalledWith(
        'route3-casing',
        'line-opacity',
        0.16000000000000003,
      );
      expect(mockMap.setPaintProperty).toHaveBeenCalledWith(
        'route3-casing',
        'line-width',
        10,
      );
      expect(mockMap.setPaintProperty).toHaveBeenCalledTimes(9);
    });

    it('should set all routes to unselected when selectedId is null', () => {
      const mockMap = {
        setPaintProperty: vi.fn(),
        getLayer: vi.fn((id: string) =>
          id === BIKE_ROUTE_LAYER_ID ? undefined : { id },
        ),
      } as unknown as mapboxgl.Map;

      const routes: BikeRoute[] = [
        {
          id: 'route1',
          name: 'Route 1',
          color: '#FF0000',
          description: 'Test route 1',
          icon: {} as IconDefinition,
          defaultWidth: 8,
          opacity: 1.0,
          distance: 5.0,
        },
        {
          id: 'route2',
          name: 'Route 2',
          color: '#00FF00',
          description: 'Test route 2',
          icon: {} as IconDefinition,
          defaultWidth: 8,
          opacity: 1.0,
          distance: 5.0,
        },
      ];

      updateRouteOpacity(mockMap, routes, null, {
        selected: 0.8,
        unselected: 0.1,
      });

      expect(mockMap.setPaintProperty).toHaveBeenCalledWith(
        'route1',
        'line-opacity',
        0.1,
      );
      expect(mockMap.setPaintProperty).toHaveBeenCalledWith(
        'route1-casing',
        'line-opacity',
        0.08000000000000002,
      );
      expect(mockMap.setPaintProperty).toHaveBeenCalledWith(
        'route2',
        'line-opacity',
        0.1,
      );
      expect(mockMap.setPaintProperty).toHaveBeenCalledWith(
        'route2-casing',
        'line-opacity',
        0.08000000000000002,
      );
      expect(mockMap.setPaintProperty).toHaveBeenCalledTimes(6);
    });

    it('should handle errors when setting paint property', () => {
      const mockMap = {
        setPaintProperty: vi.fn().mockImplementation(() => {
          throw new Error('Layer not found');
        }),
        getLayer: vi.fn().mockReturnValue(undefined),
      } as unknown as mapboxgl.Map;

      const routes: BikeRoute[] = [
        {
          id: 'nonexistent-route',
          name: 'Nonexistent Route',
          color: '#FF0000',
          description: 'Test route',
          icon: {} as IconDefinition,
          defaultWidth: 8,
          opacity: 1.0,
          distance: 5.0,
        },
      ];

      expect(() => {
        updateRouteOpacity(mockMap, routes, 'nonexistent-route', {
          selected: 0.8,
          unselected: 0.2,
        });
      }).not.toThrow();
    });
  });

  describe('ensureInlineRoutes', () => {
    it('replaces a style-backed route and inserts its GeoJSON above roads and bridges', () => {
      const layers = new Map<string, mapboxgl.AnyLayer>([
        [
          'route1',
          {
            id: 'route1',
            type: 'line',
            source: 'composite',
          } as mapboxgl.AnyLayer,
        ],
      ]);
      const mockMap = {
        getSource: vi.fn().mockReturnValue(undefined),
        addSource: vi.fn(),
        getStyle: vi.fn().mockReturnValue({
          layers: [
            { id: 'tunnel-arrow', type: 'symbol', 'source-layer': 'road' },
            { id: 'street', type: 'line', 'source-layer': 'road' },
            { id: 'street-arrow', type: 'symbol', 'source-layer': 'road' },
            { id: 'bridge', type: 'line', 'source-layer': 'road' },
            { id: 'road-label', type: 'symbol', 'source-layer': 'road' },
          ],
        }),
        getLayer: vi.fn((id: string) => layers.get(id)),
        removeLayer: vi.fn((id: string) => layers.delete(id)),
        addLayer: vi.fn((layer: mapboxgl.AnyLayer) => {
          layers.set(layer.id, layer);
        }),
      } as unknown as mapboxgl.Map;
      const route: BikeRoute = {
        id: 'route1',
        name: 'Route 1',
        color: '#2563EB',
        description: 'Test route',
        icon: {} as IconDefinition,
        defaultWidth: 8,
        opacity: 1,
        distance: 5,
      };

      const collection: GeoJSON.FeatureCollection = {
        type: 'FeatureCollection',
        features: [
          {
            type: 'Feature',
            properties: { id: 'route1' },
            geometry: {
              type: 'LineString',
              coordinates: [
                [-85.3, 35],
                [-85.31, 35.01],
              ],
            },
          },
        ],
      };

      const beforeId = routeLabelLayerId(mockMap.getStyle().layers);
      ensureInlineRoutes(mockMap, collection, [route], beforeId);

      expect(mockMap.removeLayer).toHaveBeenCalledWith('route1');
      expect(mockMap.addSource).toHaveBeenCalledWith('bike-routes-source', {
        type: 'geojson',
        data: collection,
        maxzoom: 14,
        promoteId: 'id',
        tolerance: 0.5,
      });
      expect(mockMap.addLayer).toHaveBeenCalledTimes(2);
      expect(mockMap.addLayer).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({ id: BIKE_ROUTE_CASING_LAYER_ID }),
        'road-label',
      );
      expect(mockMap.addLayer).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({ id: BIKE_ROUTE_LAYER_ID }),
        'road-label',
      );
      expect(layers.get(BIKE_ROUTE_LAYER_ID)).toMatchObject({
        id: BIKE_ROUTE_LAYER_ID,
        source: 'bike-routes-source',
      });
    });

    it('removes a runtime-owned Studio route when the database has no geometry', () => {
      const layers = new Map<string, mapboxgl.AnyLayer>([
        [
          'route1',
          {
            id: 'route1',
            type: 'line',
            source: 'composite',
          } as mapboxgl.AnyLayer,
        ],
      ]);
      const mockMap = {
        getSource: vi.fn().mockReturnValue(undefined),
        addSource: vi.fn(),
        getLayer: vi.fn((id: string) => layers.get(id)),
        removeLayer: vi.fn((id: string) => layers.delete(id)),
      } as unknown as mapboxgl.Map;
      const route: BikeRoute = {
        id: 'route1',
        name: 'Route 1',
        color: '#2563EB',
        description: 'Test route',
        icon: {} as IconDefinition,
        defaultWidth: 8,
        opacity: 1,
        distance: 5,
      };

      ensureInlineRoutes(mockMap, null, [route], undefined);

      expect(mockMap.removeLayer).toHaveBeenCalledWith('route1');
      expect(mockMap.addSource).not.toHaveBeenCalled();
      expect(layers.has('route1')).toBe(false);
    });
  });

  describe('calculateRouteBounds', () => {
    it('should calculate bounds for LineString features', () => {
      const mockMap = {
        querySourceFeatures: vi.fn().mockReturnValue([
          {
            geometry: {
              type: 'LineString',
              coordinates: [
                [-85.3, 35.0],
                [-85.31, 35.01],
                [-85.32, 35.02],
              ],
            },
          },
        ]),
      } as unknown as mapboxgl.Map;

      const mockRoute = {
        id: 'test-route',
        name: 'Test Route',
        color: '#FF0000',
        description: 'Test',
        icon: {} as IconDefinition,
        defaultWidth: 8,
        opacity: 1.0,
        distance: 5.0,
      };

      const mockLayer = {
        id: 'test-route',
        type: 'line',
        source: 'test-source',
        'source-layer': 'test-layer',
      } as mapboxgl.AnyLayer;

      const bounds = calculateRouteBounds(mockMap, mockRoute, mockLayer);

      expect(bounds).not.toBeNull();
      expect(mockMap.querySourceFeatures).toHaveBeenCalledWith('test-source', {
        sourceLayer: 'test-layer',
      });
    });

    it('should calculate bounds for MultiLineString features', () => {
      const mockMap = {
        querySourceFeatures: vi.fn().mockReturnValue([
          {
            geometry: {
              type: 'MultiLineString',
              coordinates: [
                [
                  [-85.3, 35.0],
                  [-85.31, 35.01],
                ],
                [
                  [-85.32, 35.02],
                  [-85.33, 35.03],
                ],
              ],
            },
          },
        ]),
      } as unknown as mapboxgl.Map;

      const mockRoute = {
        id: 'test-route',
        name: 'Test Route',
        color: '#FF0000',
        description: 'Test',
        icon: {} as IconDefinition,
        defaultWidth: 8,
        opacity: 1.0,
        distance: 5.0,
      };

      const mockLayer = {
        id: 'test-route',
        type: 'line',
        source: 'test-source',
        'source-layer': 'test-layer',
      } as mapboxgl.AnyLayer;

      const bounds = calculateRouteBounds(mockMap, mockRoute, mockLayer);

      expect(bounds).not.toBeNull();
    });

    it('filters shared GeoJSON sources to the requested inline route', () => {
      const mockMap = {
        querySourceFeatures: vi.fn().mockReturnValue([
          {
            geometry: {
              type: 'LineString',
              coordinates: [
                [-85.3, 35.0],
                [-85.31, 35.01],
              ],
            },
          },
        ]),
      } as unknown as mapboxgl.Map;
      const mockRoute = {
        id: 'test-route',
      } as BikeRoute;
      const filter: mapboxgl.FilterSpecification = [
        '==',
        ['get', 'id'],
        'test-route',
      ];
      const mockLayer = {
        id: 'test-route',
        type: 'line',
        source: 'inline-routes-source',
        filter,
      } as mapboxgl.AnyLayer;

      expect(
        calculateRouteBounds(mockMap, mockRoute, mockLayer),
      ).not.toBeNull();
      expect(mockMap.querySourceFeatures).toHaveBeenCalledWith(
        'inline-routes-source',
        { filter },
      );
    });

    it('should return null when layer has no source', () => {
      const mockMap = {} as mapboxgl.Map;

      const mockRoute = {
        id: 'test-route',
        name: 'Test Route',
        color: '#FF0000',
        description: 'Test',
        icon: {} as IconDefinition,
        defaultWidth: 8,
        opacity: 1.0,
        distance: 5.0,
      };

      const mockLayer = {
        id: 'test-route',
        type: 'line',
      } as mapboxgl.AnyLayer;

      const bounds = calculateRouteBounds(mockMap, mockRoute, mockLayer);

      expect(bounds).toBeNull();
    });

    it('should return null when no features found', () => {
      const mockMap = {
        querySourceFeatures: vi.fn().mockReturnValue([]),
      } as unknown as mapboxgl.Map;

      const mockRoute = {
        id: 'test-route',
        name: 'Test Route',
        color: '#FF0000',
        description: 'Test',
        icon: {} as IconDefinition,
        defaultWidth: 8,
        opacity: 1.0,
        distance: 5.0,
      };

      const mockLayer = {
        id: 'test-route',
        type: 'line',
        source: 'test-source',
        'source-layer': 'test-layer',
      } as mapboxgl.AnyLayer;

      const bounds = calculateRouteBounds(mockMap, mockRoute, mockLayer);

      expect(bounds).toBeNull();
    });
  });

  describe('findLocationInArray', () => {
    it('should find location by exact coordinates', () => {
      const locations = [
        { name: 'Location 1', latitude: 35.0456, longitude: -85.3097 },
        { name: 'Location 2', latitude: 35.0556, longitude: -85.3197 },
        { name: 'Location 3', latitude: 35.0656, longitude: -85.3297 },
      ];

      const result = findLocationInArray(locations, [-85.3197, 35.0556]);

      expect(result).toEqual(locations[1]);
    });

    it('should return undefined when location not found', () => {
      const locations = [
        { name: 'Location 1', latitude: 35.0456, longitude: -85.3097 },
      ];

      const result = findLocationInArray(locations, [-85.9999, 35.9999]);

      expect(result).toBeUndefined();
    });

    it('should work with empty array', () => {
      const result = findLocationInArray([], [-85.3097, 35.0456]);

      expect(result).toBeUndefined();
    });

    it('should match exact floating point coordinates', () => {
      const locations = [
        {
          name: 'Precise Location',
          latitude: 35.123456789,
          longitude: -85.987654321,
        },
      ];

      const result = findLocationInArray(
        locations,
        [-85.987654321, 35.123456789],
      );

      expect(result).toEqual(locations[0]);
    });
  });
});

describe('flyToBounds', () => {
  const mockBounds = {
    getWest: () => -85.5,
    getEast: () => -85.0,
    getNorth: () => 35.2,
    getSouth: () => 34.8,
  } as mapboxgl.LngLatBounds;

  it('should call map.fitBounds with padding and animation', () => {
    const mockMap = {
      fitBounds: vi.fn(),
    } as unknown as mapboxgl.Map;

    flyToBounds(mockMap, mockBounds);

    expect(mockMap.fitBounds).toHaveBeenCalledWith(mockBounds, {
      padding: 60,
      duration: 1000,
      essential: true,
    });
  });

  it('should pass bounds directly to fitBounds for any size', () => {
    const mockMap = {
      fitBounds: vi.fn(),
    } as unknown as mapboxgl.Map;

    const largeBounds = {
      getWest: () => -86.0,
      getEast: () => -84.0,
      getNorth: () => 36.0,
      getSouth: () => 34.0,
    } as mapboxgl.LngLatBounds;

    flyToBounds(mockMap, largeBounds);

    expect(mockMap.fitBounds).toHaveBeenCalledWith(largeBounds, {
      padding: 60,
      duration: 1000,
      essential: true,
    });
  });
});

describe('updateMtnBikeOpacity', () => {
  it('should set conditional expressions when a trail is selected', () => {
    const mockMap = {
      setPaintProperty: vi.fn(),
      setLayoutProperty: vi.fn(),
      getLayer: vi.fn().mockReturnValue(true),
    } as unknown as mapboxgl.Map;

    updateMtnBikeOpacity(mockMap, 'Five Points');

    // Main layer should get case expressions for line-opacity and line-width
    expect(mockMap.setPaintProperty).toHaveBeenCalledWith(
      MTN_BIKE_LAYER_ID,
      'line-opacity',
      ['case', ['==', ['get', 'Trail'], 'Five Points'], 0.9, 0.5],
    );
    expect(mockMap.setPaintProperty).toHaveBeenCalledWith(
      MTN_BIKE_LAYER_ID,
      'line-width',
      ['case', ['==', ['get', 'Trail'], 'Five Points'], 4, 3],
    );
  });

  it('should reset to default opacity and width when selectedTrailName is null', () => {
    const mockMap = {
      setPaintProperty: vi.fn(),
      setLayoutProperty: vi.fn(),
      getLayer: vi.fn().mockReturnValue(true),
    } as unknown as mapboxgl.Map;

    updateMtnBikeOpacity(mockMap, null);

    expect(mockMap.setPaintProperty).toHaveBeenCalledWith(
      MTN_BIKE_LAYER_ID,
      'line-opacity',
      0.5,
    );
    expect(mockMap.setPaintProperty).toHaveBeenCalledWith(
      MTN_BIKE_LAYER_ID,
      'line-width',
      3,
    );
    expect(mockMap.setLayoutProperty).toHaveBeenCalledWith(
      `${MTN_BIKE_LAYER_ID} Glow`,
      'visibility',
      'none',
    );
  });

  it('should handle missing casing and glow layers gracefully', () => {
    const mainLayers = new Set([MTN_BIKE_LAYER_ID]);
    const mockMap = {
      setPaintProperty: vi.fn(),
      getLayer: vi.fn((id: string) =>
        mainLayers.has(id) ? { id } : undefined,
      ),
    } as unknown as mapboxgl.Map;

    expect(() => {
      updateMtnBikeOpacity(mockMap, 'Five Points');
    }).not.toThrow();

    // 2 properties on the main layer (no casing/glow).
    expect(mockMap.setPaintProperty).toHaveBeenCalledTimes(2);
    expect(mockMap.setPaintProperty).toHaveBeenCalledWith(
      MTN_BIKE_LAYER_ID,
      'line-opacity',
      expect.anything(),
    );
  });

  it('should also update casing and glow layers when they exist and trail is selected', () => {
    const mockMap = {
      setPaintProperty: vi.fn(),
      setLayoutProperty: vi.fn(),
      getLayer: vi.fn().mockReturnValue(true),
    } as unknown as mapboxgl.Map;

    updateMtnBikeOpacity(mockMap, 'Five Points');

    // Casing layer updates
    expect(mockMap.setPaintProperty).toHaveBeenCalledWith(
      `${MTN_BIKE_LAYER_ID} Casing`,
      'line-opacity',
      expect.anything(),
    );
    expect(mockMap.setPaintProperty).toHaveBeenCalledWith(
      `${MTN_BIKE_LAYER_ID} Casing`,
      'line-width',
      expect.anything(),
    );

    // Glow layer updates
    expect(mockMap.setPaintProperty).toHaveBeenCalledWith(
      `${MTN_BIKE_LAYER_ID} Glow`,
      'line-opacity',
      expect.anything(),
    );
    expect(mockMap.setPaintProperty).toHaveBeenCalledWith(
      `${MTN_BIKE_LAYER_ID} Glow`,
      'line-width',
      expect.anything(),
    );
    expect(mockMap.setLayoutProperty).toHaveBeenCalledWith(
      `${MTN_BIKE_LAYER_ID} Glow`,
      'visibility',
      'visible',
    );
  });
});

describe('highlightMtnBikeArea', () => {
  function makeTrail(trailName: string, recArea: string): MountainBikeTrail {
    return {
      trailName,
      displayName: trailName,
      recArea,
      rating: 'intermediate',
      color: '#2563EB',
      icon: {} as IconDefinition,
    };
  }

  it('should highlight trails matching by recArea', () => {
    const mockMap = {
      setPaintProperty: vi.fn(),
      setLayoutProperty: vi.fn(),
      getLayer: vi.fn().mockReturnValue(true),
    } as unknown as mapboxgl.Map;

    const trails = [
      makeTrail('Trail A', 'Raccoon Mountain'),
      makeTrail('Trail B', 'Raccoon Mountain'),
      makeTrail('Trail C', 'Stringers Ridge'),
    ];

    highlightMtnBikeArea(mockMap, trails, 'Raccoon Mountain');

    // Should set a case/in match expression on the main layer for the area's
    // trail names (name-matched layers compare trailProp against the id list).
    const inArea = [
      'in',
      ['get', 'Trail'],
      ['literal', ['Trail A', 'Trail B']],
    ];
    expect(mockMap.setPaintProperty).toHaveBeenCalledWith(
      MTN_BIKE_LAYER_ID,
      'line-opacity',
      ['case', inArea, 0.9, 0.4],
    );
    expect(mockMap.setPaintProperty).toHaveBeenCalledWith(
      MTN_BIKE_LAYER_ID,
      'line-width',
      ['case', inArea, 3, 3],
    );
  });

  it('should do nothing when no trails match the area', () => {
    const mockMap = {
      setPaintProperty: vi.fn(),
      getLayer: vi.fn().mockReturnValue(true),
    } as unknown as mapboxgl.Map;

    const trails = [
      makeTrail('Trail A', 'Raccoon Mountain'),
      makeTrail('Trail B', 'Stringers Ridge'),
    ];

    highlightMtnBikeArea(mockMap, trails, 'Nonexistent Area');

    // No setPaintProperty calls for MTB layers since no trails matched
    expect(mockMap.setPaintProperty).not.toHaveBeenCalled();
  });
});

describe('TRAIL_LAYERS', () => {
  it('uses one database-backed layer for every Chattanooga trail', () => {
    expect(TRAIL_LAYERS).toHaveLength(1);
    expect(
      TRAIL_LAYERS.find((l) => l.layerId === MTN_BIKE_LAYER_ID),
    ).toBeDefined();
  });

  it('mountain-bike layer reads exact curated names from the Trail property', () => {
    const cfg = TRAIL_LAYERS.find((l) => l.layerId === MTN_BIKE_LAYER_ID);
    expect(cfg?.trailProp).toBe('Trail');
    expect(cfg?.matchBy).toBe('name');
  });
});

// A city whose curated layer reads from the database-backed API also carries
// the static file the database was seeded from. Without the fallback, a 503 or
// an unseeded database draws no lines while the sidebar still lists every
// trail — so clicking one zooms to blank basemap.
describe('refreshMapContent', () => {
  const route = (id: string) => ({
    type: 'Feature' as const,
    properties: { id },
    geometry: {
      type: 'LineString' as const,
      coordinates: [
        [-85.3, 35.0],
        [-85.31, 35.01],
      ],
    },
  });
  const ROUTES_URL = '/api/map/routes?city=chattanooga';

  function mapWithSources(sourceIds: string[]) {
    const setData = new Map(sourceIds.map((id) => [id, vi.fn()]));
    const map = {
      getSource: vi.fn((id: string) =>
        setData.has(id) ? { setData: setData.get(id) } : undefined,
      ),
    } as unknown as mapboxgl.Map;
    return { map, setData };
  }

  function answer(body: unknown) {
    return new Response(JSON.stringify(body), {
      headers: { 'Content-Type': 'application/json' },
    });
  }

  it('swaps fresh trails and routes into the sources the map has', async () => {
    const previousFetch = global.fetch;
    global.fetch = vi.fn(async (url: string) =>
      url === ROUTES_URL
        ? answer({
            type: 'FeatureCollection',
            features: [route('riverwalk'), route('retired')],
          })
        : answer({ type: 'FeatureCollection', features: [route('a-trail')] }),
    ) as unknown as typeof fetch;
    const { map, setData } = mapWithSources([
      MTN_BIKE_SOURCE_ID,
      BIKE_ROUTE_SOURCE_ID,
    ]);

    try {
      await refreshMapContent(map, ROUTES_URL, [
        { id: 'riverwalk' } as BikeRoute,
      ]);
    } finally {
      global.fetch = previousFetch;
    }

    expect(setData.get(MTN_BIKE_SOURCE_ID)).toHaveBeenCalledOnce();
    // Only the routes the map draws from this source.
    expect(setData.get(BIKE_ROUTE_SOURCE_ID)).toHaveBeenCalledExactlyOnceWith({
      type: 'FeatureCollection',
      features: [route('riverwalk')],
    });
  });

  it('leaves the map alone when it has no such sources', async () => {
    const previousFetch = global.fetch;
    global.fetch = vi.fn() as unknown as typeof fetch;
    const { map } = mapWithSources([]);

    try {
      await refreshMapContent(map, ROUTES_URL, []);
      expect(global.fetch).not.toHaveBeenCalled();
    } finally {
      global.fetch = previousFetch;
    }
  });

  it('keeps the current routes when the answer has none of them', async () => {
    const previousFetch = global.fetch;
    global.fetch = vi.fn(async () =>
      answer({ type: 'FeatureCollection', features: [route('other')] }),
    ) as unknown as typeof fetch;
    const { map, setData } = mapWithSources([BIKE_ROUTE_SOURCE_ID]);

    try {
      await refreshMapContent(map, ROUTES_URL, [
        { id: 'riverwalk' } as BikeRoute,
      ]);
    } finally {
      global.fetch = previousFetch;
    }

    expect(setData.get(BIKE_ROUTE_SOURCE_ID)).not.toHaveBeenCalled();
  });

  /** A loaded map with no route source: the launch's route request failed. */
  function mapWithoutRoutes() {
    const sources = new Map<string, unknown>();
    const layers = new Map<string, mapboxgl.AnyLayer>();
    const map = {
      getSource: vi.fn((id: string) => sources.get(id)),
      addSource: vi.fn((id: string, spec: unknown) => sources.set(id, spec)),
      getLayer: vi.fn((id: string) => layers.get(id)),
      removeLayer: vi.fn((id: string) => layers.delete(id)),
      addLayer: vi.fn((layer: mapboxgl.AnyLayer) => {
        layers.set(layer.id, layer);
      }),
      getStyle: vi.fn(() => ({
        layers: [{ id: 'road-label', type: 'symbol', 'source-layer': 'road' }],
      })),
    };
    return { map, layers };
  }

  it('creates the route layer when the launch had no route answer', async () => {
    const previousFetch = global.fetch;
    global.fetch = vi.fn(async () =>
      answer({
        type: 'FeatureCollection',
        features: [route('riverwalk'), route('retired')],
      }),
    ) as unknown as typeof fetch;
    const { map, layers } = mapWithoutRoutes();

    let result;
    try {
      result = await refreshMapContent(
        map as unknown as mapboxgl.Map,
        ROUTES_URL,
        [{ id: 'riverwalk', color: '#2563EB', defaultWidth: 4 } as BikeRoute],
      );
    } finally {
      global.fetch = previousFetch;
    }

    expect(map.addSource).toHaveBeenCalledExactlyOnceWith(
      BIKE_ROUTE_SOURCE_ID,
      expect.objectContaining({
        data: { type: 'FeatureCollection', features: [route('riverwalk')] },
      }),
    );
    expect([...layers.keys()]).toEqual([
      BIKE_ROUTE_CASING_LAYER_ID,
      BIKE_ROUTE_LAYER_ID,
    ]);
    // Under the road labels, where the launch would have put them.
    expect(map.addLayer).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: BIKE_ROUTE_LAYER_ID }),
      'road-label',
    );
    expect(result).toEqual({
      routeCollection: {
        type: 'FeatureCollection',
        features: [route('riverwalk'), route('retired')],
      },
      didAddRouteLayer: true,
    });
  });

  it('asks again on the next refresh while the route request keeps failing', async () => {
    const previousFetch = global.fetch;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('', { status: 503 }))
      .mockResolvedValueOnce(
        answer({ type: 'FeatureCollection', features: [route('riverwalk')] }),
      );
    global.fetch = fetchMock as unknown as typeof fetch;
    const { map } = mapWithoutRoutes();
    const routes = [{ id: 'riverwalk' } as BikeRoute];

    let first;
    let second;
    try {
      first = await refreshMapContent(
        map as unknown as mapboxgl.Map,
        ROUTES_URL,
        routes,
      );
      second = await refreshMapContent(
        map as unknown as mapboxgl.Map,
        ROUTES_URL,
        routes,
      );
    } finally {
      global.fetch = previousFetch;
      warn.mockRestore();
    }

    expect(first).toEqual({ routeCollection: null, didAddRouteLayer: false });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(second?.didAddRouteLayer).toBe(true);
  });
});

describe('loadCuratedGeojson', () => {
  const API = '/api/map/trails?city=bend';
  const STATIC = '/data/bend/trails.geojson';

  const trails = {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: { Trail: "Phil's Trail" },
        geometry: {
          type: 'LineString',
          coordinates: [
            [-121.4, 44.0],
            [-121.5, 44.1],
          ],
        },
      },
    ],
  };
  const empty = { type: 'FeatureCollection', features: [] };

  function mockMap() {
    const setData = vi.fn();
    const map = {
      getSource: vi.fn().mockReturnValue({ setData }),
    } as unknown as mapboxgl.Map;
    return { map, setData };
  }

  /** A number stands for a failing status, an Error for a network failure. */
  function mockFetch(byUrl: Record<string, unknown>) {
    global.fetch = vi.fn(async (url: string) => {
      const answer = byUrl[url];
      if (answer instanceof Error) {
        throw answer;
      }
      if (typeof answer === 'number') {
        return { ok: false, status: answer };
      }
      return { ok: true, json: async () => answer };
    }) as unknown as typeof fetch;
  }

  it('draws the API response and never fetches the fallback', async () => {
    const { map, setData } = mockMap();
    mockFetch({ [API]: trails, [STATIC]: empty });

    await loadCuratedGeojson(map, 'bend-mtb-trails-source', API, STATIC);

    expect(setData).toHaveBeenCalledWith(trails);
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it('falls back to the static file when the API fails', async () => {
    const { map, setData } = mockMap();
    const consoleError = vi
      .spyOn(console, 'error')
      .mockImplementation(() => {});
    mockFetch({ [API]: 503, [STATIC]: trails });

    await loadCuratedGeojson(map, 'bend-mtb-trails-source', API, STATIC);

    expect(setData).toHaveBeenCalledWith(trails);
    expect(consoleError).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });

  it('falls back when the API answers with no features', async () => {
    // An unseeded database is a 200 with an empty FeatureCollection.
    const { map, setData } = mockMap();
    mockFetch({ [API]: empty, [STATIC]: trails });

    await loadCuratedGeojson(map, 'bend-mtb-trails-source', API, STATIC);

    expect(setData).toHaveBeenCalledWith(trails);
  });

  it('keeps the empty API answer when the fallback is unreachable too', async () => {
    const { map, setData } = mockMap();
    mockFetch({ [API]: empty, [STATIC]: new Error('offline') });

    await loadCuratedGeojson(map, 'bend-mtb-trails-source', API, STATIC);

    expect(setData).toHaveBeenCalledWith(empty);
  });

  it('leaves the source alone when neither URL answers', async () => {
    const { map, setData } = mockMap();
    mockFetch({ [API]: 503, [STATIC]: 404 });

    await loadCuratedGeojson(map, 'bend-mtb-trails-source', API, STATIC);

    expect(setData).not.toHaveBeenCalled();
  });

  it('tolerates the source having gone away mid-fetch', async () => {
    const map = {
      getSource: vi.fn().mockReturnValue(undefined),
    } as unknown as mapboxgl.Map;
    mockFetch({ [API]: trails });

    await expect(
      loadCuratedGeojson(map, 'bend-mtb-trails-source', API, STATIC),
    ).resolves.toBeUndefined();
  });
});

describe('initMtnBikeColors', () => {
  it('sets line-color on all existing trail layers', () => {
    const mockMap = {
      getLayer: vi.fn().mockReturnValue({ id: 'test' }),
      setPaintProperty: vi.fn(),
    } as unknown as mapboxgl.Map;

    initMtnBikeColors(mockMap);

    // Should set color on each trail layer
    for (const cfg of TRAIL_LAYERS) {
      expect(mockMap.setPaintProperty).toHaveBeenCalledWith(
        cfg.layerId,
        'line-color',
        expect.anything(),
      );
    }
  });

  it('skips layers that do not exist', () => {
    const mockMap = {
      getLayer: vi.fn().mockReturnValue(undefined),
      setPaintProperty: vi.fn(),
    } as unknown as mapboxgl.Map;

    initMtnBikeColors(mockMap);

    expect(mockMap.setPaintProperty).not.toHaveBeenCalled();
  });
});

describe('hideStrayStyleLayers', () => {
  it('hides baked-in trail layers superseded by app-managed data', () => {
    const mockMap = {
      getLayer: vi.fn().mockReturnValue({ id: 'test' }),
      setLayoutProperty: vi.fn(),
    } as unknown as mapboxgl.Map;

    hideStrayStyleLayers(mockMap);

    for (const layerId of STYLE_STRAY_LAYER_IDS) {
      expect(mockMap.setLayoutProperty).toHaveBeenCalledWith(
        layerId,
        'visibility',
        'none',
      );
    }
  });

  it('does nothing when the stray layer is absent from the style', () => {
    const mockMap = {
      getLayer: vi.fn().mockReturnValue(undefined),
      setLayoutProperty: vi.fn(),
    } as unknown as mapboxgl.Map;

    hideStrayStyleLayers(mockMap);

    expect(mockMap.setLayoutProperty).not.toHaveBeenCalled();
  });
});

describe('optimized Studio trail cleanup', () => {
  it.each([false, true])(
    'falls back to the configured style after a failed fetch (prune routes: %s)',
    async (pruneStudioRoutes) => {
      const previousFetch = global.fetch;
      global.fetch = vi.fn().mockResolvedValue({ ok: false, status: 503 });
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const styleUrl = 'mapbox://styles/example/style?optimize=true';

      try {
        await expect(
          loadOptimizedMapStyle(
            testProvider('test-token', styleUrl),
            pruneStudioRoutes,
          ),
        ).resolves.toBe(styleUrl);
        expect(warn).toHaveBeenCalledOnce();
      } finally {
        global.fetch = previousFetch;
        warn.mockRestore();
      }
    },
  );

  it('removes only orphan trail data from the composite style', () => {
    const style = {
      version: 8,
      sources: {
        composite: {
          type: 'vector',
          url: `mapbox://mapbox.mapbox-streets-v8,swuller.a2odh3pm,${STYLE_STRAY_TILESET_IDS[0]},swuller.cz2gq1fn?style=test`,
        },
      },
      layers: [
        {
          id: STYLE_STRAY_LAYER_IDS[0],
          type: 'line',
          source: 'composite',
          'source-layer': 'tpl-trails',
        },
        {
          id: 'Godsey Ridge Trails',
          type: 'line',
          source: 'composite',
          'source-layer': 'LineStrings',
        },
        {
          id: 'riverwalk-loop-v3-public',
          type: 'line',
          source: 'composite',
          'source-layer': 'route',
        },
      ],
    } satisfies mapboxgl.StyleSpecification;

    const result = removeStrayTrailDataFromStyle(style);
    const composite = result.sources.composite as { url: string };

    expect(result.layers.map((layer) => layer.id)).toEqual([
      'riverwalk-loop-v3-public',
    ]);
    expect(composite.url).not.toContain(STYLE_STRAY_TILESET_IDS[0]);
    expect(composite.url).not.toContain('swuller.cz2gq1fn');
    expect(composite.url).toContain('swuller.a2odh3pm');
    expect(composite.url).toContain('?style=test');
    expect(style.layers).toHaveLength(3);
  });

  it('fetches the optimized style and prunes it before map creation', async () => {
    const previousFetch = global.fetch;
    const style = {
      version: 8,
      sources: {
        composite: {
          type: 'vector',
          url: `mapbox://mapbox.mapbox-streets-v8,${STYLE_STRAY_TILESET_IDS[0]}`,
        },
      },
      layers: [
        {
          id: STYLE_STRAY_LAYER_IDS[0],
          type: 'line',
          source: 'composite',
        },
      ],
    } satisfies mapboxgl.StyleSpecification;
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => style,
    });
    global.fetch = fetchMock;

    try {
      const result = (await loadOptimizedMapStyle(
        testProvider(
          'test-token',
          'mapbox://styles/example/style?draft=true&optimize=false&access_token=old-token',
        ),
        false,
      )) as mapboxgl.StyleSpecification;
      const request = fetchMock.mock.calls[0][0] as URL;

      expect(request.origin).toBe('https://api.mapbox.com');
      expect(request.pathname).toBe('/styles/v1/example/style');
      expect(request.searchParams.get('optimize')).toBe('true');
      expect(request.searchParams.get('access_token')).toBe('test-token');
      expect(request.searchParams.get('draft')).toBe('true');
      expect(result.layers).toEqual([]);
    } finally {
      global.fetch = previousFetch;
    }
  });
});

describe('removeOverdrawnBasemapImports', () => {
  const standardImport = {
    id: 'basemap',
    url: 'mapbox://styles/mapbox/standard',
  };

  it('drops an imported basemap that the style paints over', () => {
    const style = {
      version: 8,
      imports: [standardImport],
      sources: {},
      layers: [
        { id: 'land', type: 'background' },
        { id: 'road', type: 'line', source: 'composite' },
      ],
    } as unknown as mapboxgl.StyleSpecification;

    const result = removeOverdrawnBasemapImports(style);

    expect(result.imports).toBeUndefined();
    expect(result.layers).toBe(style.layers);
    expect(style.imports).toHaveLength(1);
  });

  it('keeps the import of a style that has no basemap of its own', () => {
    const style = {
      version: 8,
      imports: [standardImport],
      sources: {},
      layers: [{ id: 'trails', type: 'line', source: 'trails' }],
    } as unknown as mapboxgl.StyleSpecification;

    expect(removeOverdrawnBasemapImports(style)).toBe(style);
  });

  it('keeps an import that is not the Standard basemap', () => {
    const overlay = {
      id: 'trail-overlay',
      url: 'mapbox://styles/example/trail-overlay',
    };
    const style = {
      version: 8,
      imports: [standardImport, overlay],
      sources: {},
      layers: [{ id: 'land', type: 'background' }],
    } as unknown as mapboxgl.StyleSpecification;

    expect(removeOverdrawnBasemapImports(style).imports).toEqual([overlay]);
  });

  it('recognises Standard variants by URL, whatever the import is called', () => {
    for (const url of [
      'mapbox://styles/mapbox/standard',
      'mapbox://styles/mapbox/standard-satellite',
      'mapbox://styles/mapbox/standard?optimize=true',
    ]) {
      const style = {
        version: 8,
        imports: [{ id: 'base', url }],
        sources: {},
        layers: [{ id: 'land', type: 'background' }],
      } as unknown as mapboxgl.StyleSpecification;
      expect(removeOverdrawnBasemapImports(style).imports, url).toBeUndefined();
    }
  });

  it('leaves a style without imports alone', () => {
    const style = {
      version: 8,
      sources: {},
      layers: [{ id: 'land', type: 'background' }],
    } as unknown as mapboxgl.StyleSpecification;

    expect(removeOverdrawnBasemapImports(style)).toBe(style);
  });
});

describe('updateRideLayer', () => {
  function rideMap(isStyleLoaded: boolean) {
    return {
      getSource: vi.fn().mockReturnValue(undefined),
      getLayer: vi.fn().mockReturnValue(undefined),
      isStyleLoaded: vi.fn().mockReturnValue(isStyleLoaded),
      addSource: vi.fn(),
      addLayer: vi.fn(),
    } as unknown as mapboxgl.Map;
  }
  const segments: [number, number][][] = [
    [
      [-85.3, 35.0],
      [-85.31, 35.01],
    ],
  ];

  it('waits for the next fix while a new style is still loading', () => {
    const map = rideMap(false);
    expect(() => updateRideLayer(map, segments)).not.toThrow();
    expect(map.addSource).not.toHaveBeenCalled();
  });

  it('adds the track once the style can take it', () => {
    const map = rideMap(true);
    updateRideLayer(map, segments);
    expect(map.addSource).toHaveBeenCalled();
  });
});

describe('detectTrailAtPoint', () => {
  function createMockMap(
    overrides: Record<string, unknown> = {},
  ): mapboxgl.Map {
    return {
      project: vi.fn().mockReturnValue({ x: 100, y: 100 }),
      getCanvas: vi.fn().mockReturnValue({ width: 800, height: 600 }),
      getLayer: vi.fn().mockReturnValue(true),
      queryRenderedFeatures: vi.fn().mockReturnValue([]),
      ...overrides,
    } as unknown as mapboxgl.Map;
  }

  it('returns trail name when GPS point is on an MTB trail', () => {
    const mockMap = createMockMap({
      queryRenderedFeatures: vi.fn().mockReturnValue([
        {
          layer: { id: MTN_BIKE_LAYER_ID },
          properties: { Trail: 'Big Forest' },
        },
      ]),
    });

    const result = detectTrailAtPoint(mockMap, [-85.3, 35.0]);
    expect(result).toBe('Big Forest');
    expect(mockMap.project).toHaveBeenCalled();
    expect(mockMap.queryRenderedFeatures).toHaveBeenCalledWith(
      [
        [88, 88],
        [112, 112],
      ],
      { layers: expect.arrayContaining([MTN_BIKE_LAYER_ID]) },
    );
  });

  it('returns null when no features found', () => {
    const mockMap = createMockMap();
    const result = detectTrailAtPoint(mockMap, [-85.3, 35.0]);
    expect(result).toBeNull();
  });

  it('returns null when point is off-screen', () => {
    const mockMap = createMockMap({
      project: vi.fn().mockReturnValue({ x: -10, y: 100 }),
    });

    const result = detectTrailAtPoint(mockMap, [-85.3, 35.0]);
    expect(result).toBeNull();
    expect(mockMap.queryRenderedFeatures).not.toHaveBeenCalled();
  });

  it('returns null when visible trail layers do not exist on map', () => {
    const mockMap = createMockMap({
      getLayer: vi.fn().mockReturnValue(undefined),
    });

    const result = detectTrailAtPoint(mockMap, [-85.3, 35.0]);
    expect(result).toBeNull();
    expect(mockMap.queryRenderedFeatures).not.toHaveBeenCalled();
  });

  it('returns null when feature has no trail property', () => {
    const mockMap = createMockMap({
      queryRenderedFeatures: vi.fn().mockReturnValue([
        {
          layer: { id: MTN_BIKE_LAYER_ID },
          properties: {},
        },
      ]),
    });

    const result = detectTrailAtPoint(mockMap, [-85.3, 35.0]);
    expect(result).toBeNull();
  });
});

describe('queryNearbyLineFeatures', () => {
  it('queries existing layers in a touch-friendly screen-space box', () => {
    const queryRenderedFeatures = vi.fn().mockReturnValue([]);
    const mockMap = {
      getLayer: vi.fn((id: string) =>
        id === 'visible-line' ? { id } : undefined,
      ),
      queryRenderedFeatures,
    } as unknown as mapboxgl.Map;

    queryNearbyLineFeatures(
      mockMap,
      { x: 40, y: 60 },
      ['visible-line', 'missing-line'],
      10,
    );

    expect(queryRenderedFeatures).toHaveBeenCalledWith(
      [
        [30, 50],
        [50, 70],
      ],
      { layers: ['visible-line'] },
    );
  });
});

describe('removeStyleOwnedBikeRoutes', () => {
  it('removes route layers and tilesets while preserving trail tilesets', () => {
    const routeTileset = STYLE_OWNED_ROUTE_TILESET_IDS[0];
    const style = {
      version: 8,
      sources: {
        composite: {
          type: 'vector',
          url: `mapbox://mapbox.mapbox-streets-v8,${routeTileset},swuller.cvsl09xq?style=test`,
        },
      },
      layers: [
        {
          id: STYLE_OWNED_ROUTE_LAYER_IDS[0],
          type: 'line',
          source: 'composite',
          'source-layer': 'route',
        },
        {
          id: 'trail-layer',
          type: 'line',
          source: 'composite',
          'source-layer': 'trail',
        },
      ],
    } satisfies mapboxgl.StyleSpecification;

    const result = removeStyleOwnedBikeRoutes(style);
    const composite = result.sources.composite as { url: string };

    expect(result.layers.map((layer) => layer.id)).toEqual(['trail-layer']);
    expect(composite.url).not.toContain(routeTileset);
    expect(composite.url).toContain('swuller.cvsl09xq');
    expect(composite.url).toContain('?style=test');
    expect(style.layers).toHaveLength(2);
  });

  it('keeps Studio routes while pruning orphan trails for Studio-route cities', async () => {
    const previousFetch = global.fetch;
    const routeTileset = STYLE_OWNED_ROUTE_TILESET_IDS[0];
    const strayTileset = STYLE_STRAY_TILESET_IDS[0];
    const style = {
      version: 8,
      sources: {
        composite: {
          type: 'vector',
          url: `mapbox://mapbox.mapbox-streets-v8,${routeTileset},${strayTileset}`,
        },
      },
      layers: [
        {
          id: STYLE_OWNED_ROUTE_LAYER_IDS[0],
          type: 'line',
          source: 'composite',
        },
        {
          id: STYLE_STRAY_LAYER_IDS[0],
          type: 'line',
          source: 'composite',
        },
      ],
    } satisfies mapboxgl.StyleSpecification;
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => style,
    });
    global.fetch = fetchMock;

    try {
      const result = (await loadOptimizedMapStyle(
        testProvider(
          'test-token',
          'mapbox://styles/example/style?draft=true&optimize=false&access_token=old-token',
        ),
        false,
      )) as mapboxgl.StyleSpecification;
      const composite = result.sources.composite as { url: string };

      expect(result.layers.map((layer) => layer.id)).toEqual([
        STYLE_OWNED_ROUTE_LAYER_IDS[0],
      ]);
      expect(composite.url).toContain(routeTileset);
      expect(composite.url).not.toContain(strayTileset);
    } finally {
      global.fetch = previousFetch;
    }
  });

  it('fetches and prunes an optimized style for runtime route GeoJSON', async () => {
    const previousFetch = global.fetch;
    const routeTileset = STYLE_OWNED_ROUTE_TILESET_IDS[0];
    const style = {
      version: 8,
      sources: {
        composite: {
          type: 'vector',
          url: `mapbox://mapbox.mapbox-streets-v8,${routeTileset}`,
        },
      },
      layers: [
        {
          id: STYLE_OWNED_ROUTE_LAYER_IDS[0],
          type: 'line',
          source: 'composite',
        },
      ],
    } satisfies mapboxgl.StyleSpecification;
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => style,
    });
    global.fetch = fetchMock;
    const controller = new AbortController();

    try {
      const result = (await loadOptimizedMapStyle(
        testProvider(
          'test-token',
          'mapbox://styles/example/style?optimize=true',
        ),
        true,
        controller.signal,
      )) as mapboxgl.StyleSpecification;
      const request = fetchMock.mock.calls[0][0] as URL;

      expect(request.origin).toBe('https://api.mapbox.com');
      expect(request.pathname).toBe('/styles/v1/example/style');
      expect(request.searchParams.get('optimize')).toBe('true');
      expect(request.searchParams.get('access_token')).toBe('test-token');
      expect(fetchMock).toHaveBeenCalledWith(request, {
        signal: controller.signal,
      });
      expect(result.layers).toEqual([]);
      expect((result.sources.composite as { url: string }).url).not.toContain(
        routeTileset,
      );
    } finally {
      global.fetch = previousFetch;
    }
  });

  it('propagates teardown aborts instead of loading the fallback style', async () => {
    const previousFetch = global.fetch;
    const controller = new AbortController();
    const abortError = new DOMException('Aborted', 'AbortError');
    const fetchMock = vi.fn().mockRejectedValue(abortError);
    global.fetch = fetchMock;
    controller.abort();

    try {
      await expect(
        loadOptimizedMapStyle(
          testProvider(
            'test-token',
            'mapbox://styles/example/style?optimize=true',
          ),
          true,
          controller.signal,
        ),
      ).rejects.toBe(abortError);
    } finally {
      global.fetch = previousFetch;
    }
  });
});

describe('offline basemap', () => {
  it('draws on the blank offline style when the style request gets no answer offline', async () => {
    const previousFetch = global.fetch;
    global.fetch = vi.fn().mockRejectedValue(new TypeError('Load failed'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal('navigator', { onLine: false });

    try {
      await expect(
        loadOptimizedMapStyle(
          testProvider('test-token', 'mapbox://styles/example/style'),
          false,
        ),
      ).resolves.toEqual(offlineMapStyle());
    } finally {
      vi.unstubAllGlobals();
      global.fetch = previousFetch;
      warn.mockRestore();
    }
  });

  it('keeps the configured style when the style request fails while online', async () => {
    const previousFetch = global.fetch;
    global.fetch = vi.fn().mockRejectedValue(new TypeError('Load failed'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal('navigator', { onLine: true });

    try {
      await expect(
        loadOptimizedMapStyle(
          testProvider('test-token', 'mapbox://styles/example/style'),
          false,
        ),
      ).resolves.toBe('mapbox://styles/example/style');
    } finally {
      vi.unstubAllGlobals();
      global.fetch = previousFetch;
      warn.mockRestore();
    }
  });

  it('has no sources and no sprite, so nothing in it can fail to load', () => {
    const style = offlineMapStyle();

    expect(style.sources).toEqual({});
    expect(style.sprite).toBeUndefined();
    expect(style.layers.map((layer) => layer.type)).toEqual(['background']);
  });

  function fakeLoadingMap() {
    const handlers = new Map<string, Set<(event: object) => void>>();
    const map = {
      on: vi.fn((type: string, handler: (event: object) => void) => {
        if (!handlers.has(type)) handlers.set(type, new Set());
        handlers.get(type)?.add(handler);
      }),
      once: vi.fn((type: string, handler: (event: object) => void) =>
        map.on(type, handler),
      ),
      off: vi.fn((type: string, handler: (event: object) => void) =>
        handlers.get(type)?.delete(handler),
      ),
      setStyle: vi.fn(),
      fire: (type: string, event: object = {}) =>
        handlers.get(type)?.forEach((handler) => handler(event)),
    };
    return map;
  }

  it('does not give up on the map when tiles fail to load', async () => {
    const map = fakeLoadingMap();
    const loaded = waitForMapLoad(map as unknown as mapboxgl.Map, () => false);

    map.fire('error', { error: new Error('tile'), tile: {} });
    map.fire('load');

    await expect(loaded).resolves.toBeUndefined();
  });

  it('swaps in the offline style once when the style fails offline', async () => {
    const map = fakeLoadingMap();
    const loaded = waitForMapLoad(map as unknown as mapboxgl.Map, () => true);

    map.fire('error', { error: new Error('Failed to load imports') });
    map.fire('load');

    await expect(loaded).resolves.toBeUndefined();
    expect(map.setStyle).toHaveBeenCalledExactlyOnceWith(offlineMapStyle());
  });

  it('tells the offline style from a Mapbox style', () => {
    expect(isOfflineMapStyle(offlineMapStyle())).toBe(true);
    expect(
      isOfflineMapStyle({
        version: 8,
        sources: {},
        layers: [{ id: 'land', type: 'background' }],
      }),
    ).toBe(false);
    expect(isOfflineMapStyle('mapbox://styles/example/style')).toBe(false);

    const layerIds = new Set(offlineMapStyle().layers.map(({ id }) => id));
    const onOffline = {
      getLayer: (id: string) => (layerIds.has(id) ? {} : undefined),
    } as unknown as mapboxgl.Map;
    const onBasemap = {
      getLayer: () => undefined,
    } as unknown as mapboxgl.Map;
    expect(isShowingOfflineStyle(onOffline)).toBe(true);
    expect(isShowingOfflineStyle(onBasemap)).toBe(false);
  });

  const basemap: mapboxgl.StyleSpecification = {
    version: 8,
    sources: {},
    layers: [{ id: 'land', type: 'background' }],
  };

  it('restores the basemap with a full rebuild once its style loads', async () => {
    const map = fakeLoadingMap();
    const restored = restoreMapStyle(map as unknown as mapboxgl.Map, basemap);

    map.fire('error', { error: new Error('tile'), tile: {} });
    map.fire('style.load');

    await expect(restored).resolves.toBe(true);
    expect(map.setStyle).toHaveBeenCalledExactlyOnceWith(basemap, {
      diff: false,
    });
  });

  it('goes back to the offline style when the basemap fails to load', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const map = fakeLoadingMap();
    const restored = restoreMapStyle(map as unknown as mapboxgl.Map, basemap);

    map.fire('error', { error: new Error('Failed to load imports') });
    map.fire('style.load');

    await expect(restored).resolves.toBe(false);
    expect(map.setStyle).toHaveBeenLastCalledWith(offlineMapStyle(), {
      diff: false,
    });
    warn.mockRestore();
  });

  it('goes back to the offline style when the basemap never loads', async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const map = fakeLoadingMap();
    const restored = restoreMapStyle(
      map as unknown as mapboxgl.Map,
      basemap,
      1_000,
    );

    vi.advanceTimersByTime(1_000);
    map.fire('style.load');

    await expect(restored).resolves.toBe(false);
    expect(map.setStyle).toHaveBeenCalledTimes(2);
    expect(map.setStyle).toHaveBeenLastCalledWith(offlineMapStyle(), {
      diff: false,
    });
    warn.mockRestore();
    vi.useRealTimers();
  });

  it('reports a style that fails online (a revoked token)', async () => {
    const map = fakeLoadingMap();
    const loaded = waitForMapLoad(map as unknown as mapboxgl.Map, () => false);

    map.fire('error', { error: new Error('Unauthorized') });

    await expect(loaded).rejects.toThrow('Unauthorized');
    expect(map.setStyle).not.toHaveBeenCalled();
  });
});

describe('toLngLatBounds', () => {
  it('returns undefined for undefined input', () => {
    expect(toLngLatBounds(undefined)).toBeUndefined();
  });

  it('returns LngLatBounds for a valid tuple', () => {
    const bounds = toLngLatBounds([-85.33, 35.03, -85.28, 35.06]);
    expect(bounds).toBeDefined();
    expect(bounds?.getWest()).toBeCloseTo(-85.33);
    expect(bounds?.getSouth()).toBeCloseTo(35.03);
    expect(bounds?.getEast()).toBeCloseTo(-85.28);
    expect(bounds?.getNorth()).toBeCloseTo(35.06);
  });
});

describe('OSM nationwide bike trails', () => {
  it('filter includes bike-permitted, mtb-scaled, and cycleway trails', () => {
    expect(OSM_BIKE_TRAIL_FILTER[0]).toBe('any');
    const serialized = JSON.stringify(OSM_BIKE_TRAIL_FILTER);
    expect(serialized).toContain('bicycle');
    expect(serialized).toContain('designated');
    expect(serialized).toContain('mtb:scale');
    expect(serialized).toContain('cycleway');
  });

  it('filter excludes mtb/cycleway trails that deny bike or general access', () => {
    const serialized = JSON.stringify(OSM_BIKE_TRAIL_FILTER);
    // The mtb:scale / cycleway branch is gated on NOT bike-denied and NOT
    // access-restricted (bicycle/access in no/private).
    expect(serialized).toContain('access');
    expect(serialized).toContain('private');
    expect(serialized).toContain('"no"');
  });

  it('POI filter targets parking and information points', () => {
    expect(OSM_POI_FILTER[0]).toBe('any');
    const serialized = JSON.stringify(OSM_POI_FILTER);
    expect(serialized).toContain('parking');
    expect(serialized).toContain('information');
  });

  it('ensureOsmTrailsSource adds the source, line, casing, and POI layers (hidden)', () => {
    const added: Record<string, mapboxgl.LayerSpecification> = {};
    const mockMap = {
      getSource: vi.fn().mockReturnValue(undefined),
      addSource: vi.fn(),
      getLayer: vi.fn((id: string) => added[id]),
      addLayer: vi.fn((layer: mapboxgl.LayerSpecification) => {
        added[layer.id] = layer;
      }),
    } as unknown as mapboxgl.Map;

    ensureOsmTrailsSource(mockMap);

    expect(mockMap.addSource).toHaveBeenCalledWith(
      OSM_TRAILS_SOURCE_ID,
      expect.objectContaining({ type: 'vector' }),
    );
    expect(added[OSM_TRAILS_LAYER_ID]).toBeDefined();
    expect(added[OSM_TRAILS_CASING_LAYER_ID]).toBeDefined();
    expect(added[OSM_TRAILS_HIT_LAYER_ID]).toBeDefined();
    expect(added[OSM_POI_LAYER_ID]).toBeDefined();
    expect(added[OSM_POI_LAYER_ID].type).toBe('symbol');
    expect(added[OSM_TRAILS_LAYER_ID].layout?.visibility).toBe('none');
    expect(added[OSM_TRAILS_HIT_LAYER_ID].layout?.visibility).toBe('none');
    expect(added[OSM_POI_LAYER_ID].layout?.visibility).toBe('none');
  });

  it('ensureOsmTrailsSource is idempotent', () => {
    const mockMap = {
      getSource: vi.fn().mockReturnValue({}),
      addSource: vi.fn(),
      getLayer: vi.fn().mockReturnValue({}),
      addLayer: vi.fn(),
    } as unknown as mapboxgl.Map;

    ensureOsmTrailsSource(mockMap);

    expect(mockMap.addSource).not.toHaveBeenCalled();
    expect(mockMap.addLayer).not.toHaveBeenCalled();
  });

  it('setOsmTrailsVisible flips visibility on both layers', () => {
    const mockMap = {
      getLayer: vi.fn().mockReturnValue({}),
      setLayoutProperty: vi.fn(),
    } as unknown as mapboxgl.Map;

    setOsmTrailsVisible(mockMap, true);
    expect(mockMap.setLayoutProperty).toHaveBeenCalledWith(
      OSM_TRAILS_LAYER_ID,
      'visibility',
      'visible',
    );

    setOsmTrailsVisible(mockMap, false);
    expect(mockMap.setLayoutProperty).toHaveBeenCalledWith(
      OSM_TRAILS_CASING_LAYER_ID,
      'visibility',
      'none',
    );
    expect(mockMap.setLayoutProperty).toHaveBeenCalledWith(
      OSM_POI_LAYER_ID,
      'visibility',
      'none',
    );
  });
});
