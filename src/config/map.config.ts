import type { CityId } from '@/data/cities/types';
import { type MapProviderConfig, mapboxProvider } from './map-provider';

// Centralized map configuration
// This file contains geo-specific settings for each supported city. A fork can
// still replace the active config export, while this app can switch cities by
// setting NEXT_PUBLIC_CITY_ID or by mapping production hostnames with
// NEXT_PUBLIC_CITY_HOST_MAP.

interface StationGBFSConfig {
  type: 'station';
  providerName: string;
  baseUrl: string;
  endpoints: {
    stationInformation: string;
    stationStatus: string;
  };
}

interface FreeBikeGBFSConfig {
  type: 'freeBike';
  providerName: string;
  baseUrl: string;
  endpoints: {
    systemInformation: string;
    freeBikeStatus: string;
    vehicleTypes: string;
    systemPricingPlans: string;
  };
}

export type GBFSConfig = StationGBFSConfig | FreeBikeGBFSConfig;

export interface MapConfig {
  cityId: CityId;

  // Every map-vendor endpoint this city uses
  provider: MapProviderConfig;

  // Default map view
  defaultView: {
    center: [number, number]; // [longitude, latitude]
    zoom: number;
    pitch: number;
    bearing: number;
  };

  // GBFS (General Bikeshare Feed Specification) API settings
  gbfs?: GBFSConfig;

  // Region metadata
  region: {
    name: string;
    displayName: string;
    stateCode: string;
    stateName: string;
  };

  // Debug/development settings
  debug: {
    showLocationTracker: boolean;
    simulateLocation: boolean;
  };
}

// Chattanooga configuration
const chattanoogaConfig: MapConfig = {
  cityId: 'chattanooga',

  provider: mapboxProvider(),

  defaultView: {
    center: [-85.306739, 35.059623], // Outdoor Chattanooga
    zoom: 14.89,
    pitch: -22.4,
    bearing: 11,
  },

  gbfs: {
    type: 'station',
    providerName: 'Bike Chattanooga',
    baseUrl: 'https://chattanooga.publicbikesystem.net/customer/ube/gbfs/v1/en',
    endpoints: {
      stationInformation: '/station_information',
      stationStatus: '/station_status',
    },
  },

  region: {
    name: 'chattanooga',
    displayName: 'Chattanooga',
    stateCode: 'TN',
    stateName: 'Tennessee',
  },

  debug: {
    showLocationTracker: true,
    simulateLocation: false,
  },
};

const bendConfig: MapConfig = {
  cityId: 'bend',

  provider: mapboxProvider(),

  defaultView: {
    center: [-121.3153, 44.0582],
    zoom: 13,
    pitch: 0,
    bearing: 0,
  },

  gbfs: {
    type: 'freeBike',
    providerName: 'Veo',
    baseUrl: 'https://cluster-prod.veoride.com/api/shares/name/bnd/gbfs',
    endpoints: {
      systemInformation: '/system_information',
      freeBikeStatus: '/free_bike_status',
      vehicleTypes: '/vehicle_types',
      systemPricingPlans: '/system_pricing_plans',
    },
  },

  region: {
    name: 'bend',
    displayName: 'Bend',
    stateCode: 'OR',
    stateName: 'Oregon',
  },

  debug: {
    showLocationTracker: true,
    simulateLocation: false,
  },
};

export const cityConfigs: Record<CityId, MapConfig> = {
  chattanooga: chattanoogaConfig,
  bend: bendConfig,
};

const DEFAULT_CITY_ID: CityId = 'chattanooga';

/**
 * Every supported city id, in registry order. Derived from `cityConfigs` so a
 * new city is one edit: anything that validates or lists cities — API routes,
 * scripts — reads this rather than repeating the literals.
 */
export const cityIds: CityId[] = Object.keys(cityConfigs) as CityId[];

/** Shared admin-select options, derived from the city registry. */
export const cityOptions = cityIds.map((value) => ({
  label: cityConfigs[value].region.displayName,
  value,
}));

/** Narrows arbitrary input (a query param, a CLI flag) to a supported city. */
export function isCityId(value: unknown): value is CityId {
  return typeof value === 'string' && Object.hasOwn(cityConfigs, value);
}

export function parseCityId(value: string | undefined): CityId {
  return isCityId(value) ? value : DEFAULT_CITY_ID;
}

export function cityIdForHostname(
  hostname: string | undefined,
  hostMapRaw = process.env.NEXT_PUBLIC_CITY_HOST_MAP,
): CityId | undefined {
  if (!hostname || !hostMapRaw) {
    return undefined;
  }

  let hostMap: unknown;
  try {
    hostMap = JSON.parse(hostMapRaw);
  } catch {
    console.warn('NEXT_PUBLIC_CITY_HOST_MAP must be a JSON object.');
    return undefined;
  }
  if (!hostMap || typeof hostMap !== 'object' || Array.isArray(hostMap)) {
    console.warn('NEXT_PUBLIC_CITY_HOST_MAP must be a JSON object.');
    return undefined;
  }

  const normalizedHostname = normalizeHostname(hostname);
  const mapped = Object.hasOwn(hostMap, normalizedHostname)
    ? (hostMap as Record<string, unknown>)[normalizedHostname]
    : undefined;
  return isCityId(mapped) ? mapped : undefined;
}

/** Resolve a `?city=` value. Repeated params follow URLSearchParams.get() and
 * use the first value so the server and browser cannot select different cities. */
export function cityIdForQuery(value: unknown): CityId | undefined {
  const candidate = Array.isArray(value) ? value[0] : value;
  return typeof candidate === 'string'
    ? parseCityIdOrUndefined(candidate)
    : undefined;
}

export function resolveActiveCityId(
  hostname?: string,
  cityQuery: unknown = getBrowserCityQuery(),
): CityId {
  return (
    cityIdForQuery(cityQuery) ??
    cityIdForHostname(hostname ?? getBrowserHostname()) ??
    parseCityId(process.env.NEXT_PUBLIC_CITY_ID)
  );
}

function parseCityIdOrUndefined(value: string | undefined): CityId | undefined {
  return isCityId(value) ? value : undefined;
}

function getBrowserHostname(): string | undefined {
  if (typeof window === 'undefined') {
    return undefined;
  }
  return window.location.hostname;
}

function getBrowserCityQuery(): string | undefined {
  if (typeof window === 'undefined') {
    return undefined;
  }
  return new URLSearchParams(window.location.search).get('city') ?? undefined;
}

function normalizeHostname(hostname: string): string {
  return hostname.toLowerCase().replace(/:\d+$/, '').replace(/\.$/, '');
}

// Resolved once at module load, from the browser's ?city override or hostname
// when there is one.
// There is no window on the server, so on any server surface this is the env
// default city and nothing else: code that must honour host routing has to
// resolve from the request itself, via `resolveActiveCityId(hostname, city)` or
// `mapConfigForHostname(hostname, city)`.
export const activeCityId = resolveActiveCityId();

// Export the active configuration. A fork can swap this for its own MapConfig,
// while this app can select one of the stored city configs via env.
export const mapConfig = cityConfigs[activeCityId];

export function mapConfigForHostname(
  hostname: string | undefined,
  cityQuery?: unknown,
): MapConfig {
  return cityConfigs[resolveActiveCityId(hostname, cityQuery)];
}
