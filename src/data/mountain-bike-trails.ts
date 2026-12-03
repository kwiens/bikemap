import type { IconDefinition } from '@fortawesome/free-solid-svg-icons';
import type { OsmTrailDetails } from './osm-trails';
import { slugify } from '@/utils/string';

// Stable runtime ids for Chattanooga's database-backed regional trail layer.
// The source is attached from GeoJSON in the city config; these ids stay fixed
// so styling, selection, and hit-testing do not care where geometry came from.
export const MTN_BIKE_LAYER_ID = 'mtb-trails';
export const MTN_BIKE_SOURCE_ID = 'mtb-trails-source';

// Mountain Bike Trails Interface and Data
export interface MountainBikeTrail {
  slug?: string; // Canonical source slug when it differs from the display name
  trailName: string; // Trail property value from the curated source features
  displayName: string; // Human-friendly display name
  recArea: string; // Recreation area grouping
  // Sidebar heading this trail's area sits under. Set when the area came from
  // the database and carries one; otherwise `regionFor` derives it from the
  // built-in REGION_MAP.
  region?: string;
  rating: string; // "easy" | "intermediate" | "advanced" | "expert" | ""
  color: string; // Display color
  icon: IconDefinition;
  distance?: number; // Trail length in miles
  elevationGain?: number; // Total climbing in feet
  elevationLoss?: number; // Total descending in feet
  elevationMin?: number; // Lowest point in feet
  elevationMax?: number; // Highest point in feet
  defaultBounds?: [number, number, number, number]; // [swLng, swLat, neLng, neLat]
  bounds?: mapboxgl.LngLatBounds;
  // OSM way ids this trail rides on. Set for cities whose curated layer renders
  // from the OSM trails tileset (matched by OSM_ID rather than a trail name) —
  // see CuratedTrailLayerConfig.matchBy. Unset for tileset-name layers.
  osmIds?: number[];
}

export function slugForTrail(
  trail: Pick<MountainBikeTrail, 'slug' | 'trailName'>,
): string {
  return trail.slug ?? slugify(trail.trailName);
}

export interface ElevationProfileGapDetail {
  feet: number;
  from: [number, number];
  to: [number, number];
}

export interface ElevationProfile {
  trail: string;
  distance: number; // Total distance in feet
  gain: number;
  loss: number;
  min: number;
  max: number;
  profile: [number, number, number, number][]; // [distance_ft, elevation_ft, lng, lat]
  // Boundaries between separately measured sections. Distance and elevation
  // across the boundary are excluded from the trail totals.
  geometryGapDetails?: ElevationProfileGapDetail[];
  // Spurs off the charted line, in the same tuple shape with distance from
  // each branch's own start. Part of the trail — its distance, climbing,
  // bounds and GPX — but not drawn on the chart, where a spur that goes out
  // and back can only appear as a jump.
  branches?: [number, number, number, number][][];
  // OSM trails only: a tiny tag summary shown beneath the pane header. Curated
  // trails and recorded rides leave this undefined.
  osm?: OsmTrailDetails;
}

// Maps recArea to its geographic region
const REGION_MAP: Record<string, string> = {
  '5 Points': 'Lookout Mountain',
  Durham: 'Lookout Mountain',
  'Lula Lake': 'Lookout Mountain',
  'Lookout Mountain': 'Lookout Mountain',
  'Cloudland Canyon State Park': 'Lookout Mountain',
  "Walden's Ridge Park": 'North Shore & Red Bank',
  'Stringers Ridge': 'North Shore & Red Bank',
  'Greenway Farms': 'North Shore & Red Bank',
  'Raccoon Mountain': 'Raccoon Mountain',
  'White Oak Mountain': 'East Chattanooga',
  'Enterprise South': 'East Chattanooga',
  'Collegedale Greenways': 'East Chattanooga',
  'Booker T Washington State Park': 'East Chattanooga',
  'Harrison Bay State Park': 'East Chattanooga',
  'Chattanooga Greenways': 'Urban Chattanooga',
  'Houston Valley': 'Northwest Georgia',
  'Chickamauga Battlefield National Military Park': 'Northwest Georgia',
  Ringgold: 'Northwest Georgia',
  Cleveland: 'Cleveland',
  'Godsey Ridge': 'North Shore & Red Bank',
};

export function regionFor(recArea: string): string {
  return REGION_MAP[recArea] ?? 'Other';
}

// The ~3,000-line trail data array lives in mountain-bike-trails.data.ts so
// this module stays readable. The scripts in scripts/ edit that data file.
export { mountainBikeTrails } from './mountain-bike-trails.data';
