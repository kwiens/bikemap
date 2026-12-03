import {
  faRoute,
  type IconDefinition,
} from '@fortawesome/free-solid-svg-icons';
import { slugify } from '@/utils/string';

/** Route ids survive renames. Accept the original name-based URLs on read. */
export function routeFromLink(
  routes: readonly BikeRoute[],
  value: string | undefined,
): BikeRoute | undefined {
  if (!value) return undefined;
  return (
    routes.find((route) => route.id === value) ??
    routes.find((route) => slugify(route.name) === value)
  );
}

export interface BikeRoute {
  id: string; // Mapbox layer ID
  name: string; // Display name
  color: string; // Route color
  description: string; // Route description
  icon: IconDefinition; // Route icon
  defaultWidth: number; // Default line width
  opacity: number; // Line opacity (0-1)
  distance: number; // Route distance in miles
  featured?: boolean; // List in the home map's Casual menu
  isDirectional?: boolean; // Show arrows when this route is selected
  reverseDirection?: boolean; // Flip arrow direction on this route
  reverseArrowBounds?: [number, number, number, number][]; // Flip arrow geometry within [swLng, swLat, neLng, neLat]
  defaultBounds?: [number, number, number, number]; // [swLng, swLat, neLng, neLat] fallback
  bounds?: mapboxgl.LngLatBounds; // Runtime-calculated bounds
  kind?: RouteKind; // Editorial classification; does not change map behavior
  geometrySource?: RouteGeometrySource; // Public geometry authority selected in Payload
}

export type RouteKind = 'ride' | 'greenway' | 'path' | 'trail';
export type RouteGeometrySource =
  | 'composed'
  | 'drawn'
  | 'imported'
  | 'studio'
  | 'trail';

export const bikeRoutes: BikeRoute[] = [
  {
    id: 'riverwalk-loop-v3-public',
    name: 'Riverwalk Loop',
    color: '#2563EB',
    description: 'Explore the riverwalk and visit the aquarium. Low traffic.',
    icon: faRoute,
    defaultWidth: 8,
    opacity: 1.0,
    kind: 'ride',
    distance: 7.7,
    isDirectional: true,
    reverseDirection: true,
    // The source geometry reverses direction around the 5th/Lookout half of
    // the downtown rectangle. Flip those two legs before applying the
    // route-wide reverseDirection so the complete loop runs clockwise.
    reverseArrowBounds: [
      [-85.3076, 35.0509, -85.3063, 35.0511], // East 5th Street
      [-85.30655, 35.04965, -85.30625, 35.0511], // Lookout Street
    ],
    defaultBounds: [-85.326925, 35.028003, -85.301479, 35.061734],
  },
  {
    id: 'zoo-loop-v2-full-public',
    name: 'Zoo Loop',
    color: '#F97316',
    description:
      'Fun route through the university to visit the zoo and a nearby park. Moderate traffic.',
    icon: faRoute,
    defaultWidth: 8,
    opacity: 1.0,
    kind: 'ride',
    distance: 5.4,
    isDirectional: true,
    defaultBounds: [-85.307614, 35.037548, -85.281097, 35.061733],
  },
  {
    id: 'Riverwalk_trail-test-public',
    name: 'Riverwalk Greenway Trail',
    color: '#059669',
    description:
      'Fun route through the university to visit the zoo and a nearby park. No traffic.',
    icon: faRoute,
    defaultWidth: 8,
    opacity: 1.0,
    kind: 'greenway',
    distance: 14.1,
    defaultBounds: [-85.328424, 35.009749, -85.230088, 35.102443],
  },
  {
    id: 'South_Chick_GreenWay-public',
    name: 'South Chickamauga Creek',
    color: '#7C3AED',
    description: 'A new bike route to explore. No traffic.',
    icon: faRoute,
    defaultWidth: 8,
    opacity: 1.0,
    kind: 'greenway',
    distance: 9.9,
    defaultBounds: [-85.260157, 35.042472, -85.212365, 35.089989],
  },
  {
    id: 'cherokeeloop',
    name: 'Cherokee Loop',
    color: '#F97316',
    description: 'Route into Red Bank. Moderate traffic.',
    icon: faRoute,
    defaultWidth: 8,
    opacity: 1.0,
    kind: 'ride',
    distance: 6.5,
    isDirectional: true,
    defaultBounds: [-85.320807, 35.060177, -85.300536, 35.089277],
  },
  {
    id: 'Moccasin Bend Route',
    name: 'Moccasin Bend Route',
    color: '#DC2626',
    description: 'Scenic route around Moccasin Bend with river views.',
    icon: faRoute,
    defaultWidth: 8,
    opacity: 1.0,
    kind: 'ride',
    distance: 2.3,
    isDirectional: true,
    defaultBounds: [-85.333107, 35.052837, -85.305119, 35.062845],
  },
];
