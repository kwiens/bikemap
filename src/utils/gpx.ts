// GPX 1.1 generation from GeoJSON features, recorded rides, and elevation
// profiles. Spec: https://www.topografix.com/gpx/1/1/

import type * as GeoJSON from 'geojson';
import { splitRideSegments, type StoredRidePoint } from '../data/ride';
import { mapConfig } from '@/config/map.config';
import { siteConfig } from '@/config/site.config';
import type { ElevationProfile } from '@/data/mountain-bike-trails';
import { MAX_RIDE_NAME_LENGTH } from '@/platform/native/protocol';
import { elevationProfileBreaks } from './elevation-profile';
import { FEET_PER_METER } from './format';

export function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function extractSegments(features: GeoJSON.Feature[]): GeoJSON.Position[][] {
  const segments: GeoJSON.Position[][] = [];
  for (const feature of features) {
    const geom = feature.geometry;
    if (geom.type === 'LineString') {
      segments.push(geom.coordinates);
    } else if (geom.type === 'MultiLineString') {
      for (const line of geom.coordinates) {
        segments.push(line);
      }
    }
  }
  return segments;
}

function buildTrack(
  name: string,
  description: string,
  segments: GeoJSON.Position[][],
): string {
  const trksegs = segments
    .map((seg) => {
      const trkpts = seg
        .map(
          (coord) =>
            `      <trkpt lat="${coord[1]}" lon="${coord[0]}"></trkpt>`,
        )
        .join('\n');
      return `    <trkseg>\n${trkpts}\n    </trkseg>`;
    })
    .join('\n');

  return `  <trk>
    <name>${escapeXml(name)}</name>
    <desc>${escapeXml(description)}</desc>
${trksegs}
  </trk>`;
}

export interface GpxRoute {
  name: string;
  description: string;
  features: GeoJSON.Feature[];
}

export interface RideGpxInput {
  name: string;
  points: StoredRidePoint[];
  /** Write each point's time. Off for an untimed route, whose points carry
   *  only the time it was imported. Defaults to on. */
  includeTimes?: boolean;
}

export function buildRideGpx(input: RideGpxInput): string {
  const trksegs = splitRideSegments(input.points)
    .map((segment) => {
      const trkpts = segment
        .map((p) => {
          const children: string[] = [];
          if (p.altitude !== null) {
            children.push(`        <ele>${p.altitude.toFixed(1)}</ele>`);
          }
          if (input.includeTimes !== false) {
            children.push(
              `        <time>${new Date(p.timestamp).toISOString()}</time>`,
            );
          }
          return children.length > 0
            ? `      <trkpt lat="${p.lat}" lon="${p.lng}">\n${children.join('\n')}\n      </trkpt>`
            : `      <trkpt lat="${p.lat}" lon="${p.lng}"/>`;
        })
        .join('\n');
      return `    <trkseg>\n${trkpts}\n    </trkseg>`;
    })
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx xmlns="http://www.topografix.com/GPX/1/1"
     xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
     xsi:schemaLocation="http://www.topografix.com/GPX/1/1 http://www.topografix.com/GPX/1/1/gpx.xsd"
     version="1.1"
     creator="${escapeXml(siteConfig.name)}">
  <metadata>
    <name>${escapeXml(input.name)}</name>
  </metadata>
  <trk>
    <name>${escapeXml(input.name)}</name>
${trksegs}
  </trk>
</gpx>`;
}

/**
 * Build a GPX track from elevation-profile points
 * ([distanceFt, elevationFt, lng, lat] tuples — elevation converts to meters).
 */
export function buildProfileGpx(
  name: string,
  points: [number, number, number, number][],
  gapDetails: ElevationProfile['geometryGapDetails'] = [],
  branches: ElevationProfile['branches'] = [],
): string {
  const breaks = elevationProfileBreaks(points, gapDetails);
  const segments: [number, number, number, number][][] = [];
  for (let index = 0; index < points.length; index++) {
    if (index === 0 || breaks.has(index)) {
      segments.push([]);
    }
    segments[segments.length - 1].push(points[index]);
  }
  // Spurs are left off the chart, but a download of the trail includes them.
  segments.push(...branches.filter((branch) => branch.length > 0));
  const trksegs = segments
    .map((segment) => {
      const trkpts = segment
        .map(
          ([, elev, lng, lat]) =>
            `      <trkpt lat="${lat}" lon="${lng}"><ele>${(elev / FEET_PER_METER).toFixed(1)}</ele></trkpt>`,
        )
        .join('\n');
      return `    <trkseg>\n${trkpts}\n    </trkseg>`;
    })
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx xmlns="http://www.topografix.com/GPX/1/1"
     xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
     xsi:schemaLocation="http://www.topografix.com/GPX/1/1 http://www.topografix.com/GPX/1/1/gpx.xsd"
     version="1.1"
     creator="${escapeXml(siteConfig.name)}">
  <metadata>
    <name>${escapeXml(name)}</name>
  </metadata>
  <trk>
    <name>${escapeXml(name)}</name>
${trksegs}
  </trk>
</gpx>`;
}

export function buildGpx(routes: GpxRoute[]): string | null {
  const tracks: string[] = [];

  for (const route of routes) {
    const segments = extractSegments(route.features);
    if (segments.length === 0) continue;
    tracks.push(buildTrack(route.name, route.description, segments));
  }

  if (tracks.length === 0) return null;

  const region = mapConfig.region.displayName;
  const metaName =
    routes.length === 1 ? routes[0].name : `${region} Bike Routes`;
  const metaDesc =
    routes.length === 1
      ? routes[0].description
      : `All bike routes in ${region}`;

  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx xmlns="http://www.topografix.com/GPX/1/1"
     xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
     xsi:schemaLocation="http://www.topografix.com/GPX/1/1 http://www.topografix.com/GPX/1/1/gpx.xsd"
     version="1.1"
     creator="${escapeXml(siteConfig.name)}">
  <metadata>
    <name>${escapeXml(metaName)}</name>
    <desc>${escapeXml(metaDesc)}</desc>
  </metadata>
${tracks.join('\n')}
</gpx>`;
}

// ---------------------------------------------------------------------------
// Reading. A GPX handed to the app comes from anywhere, so nothing in it is
// trusted: points outside the globe are dropped, elevations and times that
// make no sense are ignored, and a huge track is thinned to a bound.

/** Past about 14 hours at one point a second. Longer tracks keep an even
 *  sample, so the line and its totals stay close and the map stays quick. */
export const MAX_GPX_POINTS = 50_000;
/** Deeper than the Dead Sea shore, higher than any road on Earth. */
const MIN_ELEVATION_M = -500;
const MAX_ELEVATION_M = 9000;
/** GPS predates this; anything earlier is a placeholder, not a time. */
const MIN_GPX_TIME_MS = Date.UTC(1990, 0, 1);
const MAX_GPX_FUTURE_MS = 24 * 60 * 60 * 1000;

export interface GpxPoint {
  lat: number;
  lng: number;
  altitude: number | null;
  /** Unix ms, or null when the file has none (a planned route). */
  timestamp: number | null;
  /** The first point of a later track segment. */
  segmentStart?: boolean;
}

export interface ParsedGpx {
  /** The file's own track name, if it has one. */
  name: string | null;
  points: GpxPoint[];
  /** Points beyond MAX_GPX_POINTS were dropped evenly. */
  wasThinned: boolean;
}

/** `not-gpx`: not an XML document with a `<gpx>` root. `no-track`: fewer
 *  than two usable points. */
export type GpxParseResult =
  | { ok: true; gpx: ParsedGpx }
  | { ok: false; reason: 'not-gpx' | 'no-track' };

/**
 * Read a track from GPX 1.0 or 1.1 text: every `<trkseg>` in order, or the
 * `<rte>` points when the file has no track. Times are kept only when every
 * point has one and they never run backwards; otherwise the track has none.
 */
export function parseGpx(
  text: string,
  { maxPoints = MAX_GPX_POINTS, now = Date.now() } = {},
): GpxParseResult {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  const root = doc.documentElement;
  // A GPX has no use for a DTD, and refusing one keeps entity expansion out
  // of the question.
  if (
    doc.doctype !== null ||
    !root ||
    root.localName !== 'gpx' ||
    doc.getElementsByTagName('parsererror').length > 0
  ) {
    return { ok: false, reason: 'not-gpx' };
  }

  let segments = childGroups(root, 'trk', 'trkseg', 'trkpt');
  if (segments.every((segment) => segment.length === 0)) {
    segments = childGroups(root, 'rte', null, 'rtept');
  }
  const total = segments.reduce((count, segment) => count + segment.length, 0);
  const budget = Math.max(2, maxPoints);
  // A thinned track keeps each segment's last point as well as every
  // stride-th one, so those ends come out of the budget first; otherwise a
  // file of many short segments would fill it before the track ends. With
  // too many segments for that, only the track's own last point is kept.
  const segmentCount = segments.filter((segment) => segment.length > 0).length;
  const keepsSegmentEnds = segmentCount * 2 <= budget;
  const reserved = keepsSegmentEnds ? segmentCount : 1;
  const stride =
    total <= budget ? 1 : Math.ceil(total / Math.max(1, budget - reserved));

  const points: GpxPoint[] = [];
  let index = 0;
  let isTimed = true;
  let lastTime = -Infinity;
  let isCut = false;
  for (const segment of segments) {
    let isFirstOfSegment = points.length > 0;
    for (let i = 0; i < segment.length; i++, index++) {
      const isEnd = keepsSegmentEnds
        ? i === segment.length - 1
        : index === total - 1;
      if (index % stride !== 0 && !isEnd) continue;
      const point = readPoint(segment[i], now);
      if (!point) continue;
      if (point.timestamp === null || point.timestamp < lastTime) {
        isTimed = false;
      } else {
        lastTime = point.timestamp;
      }
      if (isFirstOfSegment) {
        point.segmentStart = true;
        isFirstOfSegment = false;
      }
      points.push(point);
      if (points.length >= maxPoints) {
        isCut = index < total - 1;
        break;
      }
    }
    if (points.length >= maxPoints) break;
  }

  if (points.length < 2) return { ok: false, reason: 'no-track' };
  if (!isTimed) {
    for (const point of points) point.timestamp = null;
  }
  return {
    ok: true,
    gpx: { name: trackName(root), points, wasThinned: stride > 1 || isCut },
  };
}

/** `<parent>/<group>/<item>` element lists, one per group (or one per
 *  parent when `group` is null), matched by local name so GPX 1.0 and 1.1
 *  namespaces both read. */
function childGroups(
  root: Element,
  parent: string,
  group: string | null,
  item: string,
): Element[][] {
  const groups: Element[][] = [];
  for (const parentElement of children(root, parent)) {
    const holders = group ? children(parentElement, group) : [parentElement];
    for (const holder of holders) groups.push(children(holder, item));
  }
  return groups;
}

function children(element: Element, localName: string): Element[] {
  const found: Element[] = [];
  for (const child of element.children) {
    if (child.localName === localName) found.push(child);
  }
  return found;
}

function readPoint(element: Element, now: number): GpxPoint | null {
  const lat = readNumber(element.getAttribute('lat'));
  const lng = readNumber(element.getAttribute('lon'));
  if (lat === null || lng === null || Math.abs(lat) > 90 || Math.abs(lng) > 180)
    return null;

  let altitude: number | null = null;
  let timestamp: number | null = null;
  for (const child of element.children) {
    if (child.localName === 'ele') {
      const ele = readNumber(child.textContent);
      if (ele !== null && ele >= MIN_ELEVATION_M && ele <= MAX_ELEVATION_M)
        altitude = ele;
    } else if (child.localName === 'time') {
      const time = Date.parse((child.textContent ?? '').trim());
      if (time >= MIN_GPX_TIME_MS && time <= now + MAX_GPX_FUTURE_MS)
        timestamp = time;
    }
  }
  return { lat, lng, altitude, timestamp };
}

function readNumber(raw: string | null | undefined): number | null {
  if (raw === null || raw === undefined) return null;
  const trimmed = raw.trim();
  if (trimmed === '') return null;
  const value = Number(trimmed);
  return Number.isFinite(value) ? value : null;
}

function trackName(root: Element): string | null {
  const holders = [
    ...children(root, 'metadata'),
    ...children(root, 'trk'),
    ...children(root, 'rte'),
  ];
  for (const holder of holders) {
    const [nameElement] = children(holder, 'name');
    const name = nameElement?.textContent?.trim().replace(/\s+/g, ' ');
    if (name) return name.slice(0, MAX_RIDE_NAME_LENGTH);
  }
  return null;
}
