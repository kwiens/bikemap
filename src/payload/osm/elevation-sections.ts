import { lengthMeters, walkingOrder } from './assemble';
import { dropRepeatedPoints } from './geometry';

type Position = [number, number];

interface ElevationSection {
  coordinates: Position[];
  firstPart: number;
  lastPart: number;
}

export interface ElevationLayout {
  /**
   * Pieces off the charted route: spurs, and the shorter arm at a fork. Still
   * trail — measured, kept in the GPX download — but never drawn on the chart,
   * where a spur that goes out and back can only appear as a jump.
   */
  branches: Position[][];
  /**
   * Continuous lines in walking order. Consecutive sections never share a
   * point: between each pair is a real gap in the geometry.
   */
  sections: ElevationSection[];
}

// GIS slivers such as Crabtree's 4 cm stub have no meaningful measurement.
export const MIN_ELEVATION_PART_METERS = 0.1;
const MAX_LOOP_START_PARTS = 100;

/**
 * DFS steps allowed per connected group when searching for its longest route.
 * A longest route is exponential to search in general, but trail groups are
 * nearly trees with a handful of pieces; the most branched trail in either
 * city needs a few hundred steps. Past the budget the longest route found so
 * far is used, which is still one continuous line.
 */
const ROUTE_SEARCH_STEPS = 50_000;

/**
 * Splits a trail's parts into the line its elevation chart draws and the
 * branches it leaves off.
 *
 * Only coincident points establish connectivity. Near misses and crossings can
 * be separate paths and need source evidence before being joined. An end can
 * coincide with another part's end, or with a point partway along it: a spur
 * leaving the middle of a greenway shares that vertex. The part is cut there,
 * so every meeting is end to end.
 *
 * Each connected group is charted along its longest route through those
 * meetings, and every piece off that route is a branch. Charting a branch
 * would put it after the line it leaves, behind a cliff: Mouse Creek Greenway
 * Phase 3's spur leaves 1,851 ft along the greenway but was charted after
 * 3,812 ft, 53 ft lower.
 */
export function elevationLayout(parts: Position[][]): ElevationLayout {
  const pieces = cutAtJunctions(parts.map(dropRepeatedPoints));
  if (pieces.length === 0) {
    return { branches: [], sections: [] };
  }

  const routes = groupsOf(pieces).map((group) => longestRoute(group, pieces));
  const onRoute = new Set(routes.flat().map(({ piece }) => piece));
  const branches = pieces
    .filter((_, index) => !onRoute.has(index))
    .map(({ coordinates }) => coordinates);

  const ends = routes.map((route) => [
    startOf(route[0], pieces),
    startOf(oppositeOf(route[route.length - 1]), pieces),
  ]);
  const sections = routes.map((route, index) => {
    const [first, last] = ends[index];
    // A multipart loop has no inherent start. Pick its junction nearest the
    // other sections so its arbitrary start doesn't inflate a real gap.
    // This search is quadratic in part count and skipped for large imports.
    const isLoop =
      route.length > 1 && first[0] === last[0] && first[1] === last[1];
    if (isLoop && parts.length <= MAX_LOOP_START_PARTS) {
      const start = loopStart(route, pieces, ends, index);
      route = [...route.slice(start), ...route.slice(0, start)];
    }
    return sectionAlong(route, pieces);
  });

  // Retain walking order for display while sampling every section separately.
  const ordered = walkingOrder(
    sections.map(({ coordinates }) => coordinates),
  ).map(({ index, reversed }) => {
    const section = sections[index];
    return reversed
      ? {
          coordinates: [...section.coordinates].reverse(),
          firstPart: section.lastPart,
          lastPart: section.firstPart,
        }
      : section;
  });

  return { branches, sections: ordered };
}

interface Piece {
  coordinates: Position[];
  /** Coordinate keys of the start and end. */
  ends: [string, string];
  lengthMeters: number;
  /** Index into the input parts. */
  part: number;
}

interface RouteStep {
  piece: number;
  reversed: boolean;
}

/**
 * Cuts every part at interior points where another part ends. Cost is
 * O(total points): ends are looked up by exact coordinate.
 */
function cutAtJunctions(lines: Position[][]): Piece[] {
  const usable = lines
    .map((coordinates, part) => ({ coordinates, part }))
    .filter(
      ({ coordinates }) =>
        coordinates.length >= 2 &&
        lengthMeters([coordinates]) >= MIN_ELEVATION_PART_METERS,
    );

  const endKeys = new Set(
    usable.flatMap(({ coordinates }) => [
      keyOf(coordinates[0]),
      keyOf(coordinates[coordinates.length - 1]),
    ]),
  );

  return usable.flatMap(({ coordinates, part }) => {
    const pieces: Position[][] = [];
    let start = 0;
    for (let index = 1; index < coordinates.length - 1; index++) {
      if (endKeys.has(keyOf(coordinates[index]))) {
        pieces.push(coordinates.slice(start, index + 1));
        start = index;
      }
    }
    pieces.push(coordinates.slice(start));

    return pieces.map((piece) => ({
      coordinates: piece,
      ends: [keyOf(piece[0]), keyOf(piece[piece.length - 1])] as [
        string,
        string,
      ],
      lengthMeters: lengthMeters([piece]),
      part,
    }));
  });
}

/** Piece indexes grouped by the points they share, directly or not. */
function groupsOf(pieces: Piece[]): number[][] {
  const piecesAt = new Map<string, number[]>();
  for (const [index, { ends }] of pieces.entries()) {
    for (const key of ends) {
      piecesAt.set(key, [...(piecesAt.get(key) ?? []), index]);
    }
  }

  const seen = new Set<number>();
  const groups: number[][] = [];
  for (let first = 0; first < pieces.length; first++) {
    if (seen.has(first)) continue;
    const group: number[] = [];
    const queue = [first];
    seen.add(first);
    while (queue.length > 0) {
      const piece = queue.pop() as number;
      group.push(piece);
      for (const key of pieces[piece].ends) {
        for (const other of piecesAt.get(key) ?? []) {
          if (!seen.has(other)) {
            seen.add(other);
            queue.push(other);
          }
        }
      }
    }
    groups.push(group.sort((a, b) => a - b));
  }
  return groups;
}

/**
 * The longest route through a group using no piece twice, so a loop is charted
 * whole. Of a route and its reverse, the one keeping more length in the
 * supplied direction wins.
 */
function longestRoute(group: number[], pieces: Piece[]): RouteStep[] {
  if (group.length === 1) {
    return [{ piece: group[0], reversed: false }];
  }

  const exits = new Map<string, RouteStep[]>();
  for (const piece of group) {
    const [start, end] = pieces[piece].ends;
    exits.set(start, [...(exits.get(start) ?? []), { piece, reversed: false }]);
    exits.set(end, [...(exits.get(end) ?? []), { piece, reversed: true }]);
  }

  let best = { forwardMeters: -1, meters: -1, steps: [] as RouteStep[] };
  let budget = ROUTE_SEARCH_STEPS;
  const used = new Set<number>();
  const steps: RouteStep[] = [];

  const consider = (meters: number) => {
    const forwardMeters = steps.reduce(
      (sum, { piece, reversed }) =>
        sum + (reversed ? -1 : 1) * pieces[piece].lengthMeters,
      0,
    );
    const isLonger = meters > best.meters + 1e-6;
    const isTied = Math.abs(meters - best.meters) <= 1e-6;
    if (isLonger || (isTied && forwardMeters > best.forwardMeters)) {
      best = { forwardMeters, meters, steps: [...steps] };
    }
  };

  const extend = (key: string, meters: number) => {
    consider(meters);
    for (const exit of exits.get(key) ?? []) {
      if (budget <= 0) return;
      if (used.has(exit.piece)) continue;
      budget -= 1;
      used.add(exit.piece);
      steps.push(exit);
      const [start, end] = pieces[exit.piece].ends;
      extend(
        exit.reversed ? start : end,
        meters + pieces[exit.piece].lengthMeters,
      );
      steps.pop();
      used.delete(exit.piece);
    }
  };

  for (const key of exits.keys()) {
    extend(key, 0);
  }
  return best.steps;
}

function loopStart(
  route: RouteStep[],
  pieces: Piece[],
  ends: Position[][],
  routeIndex: number,
): number {
  let start = 0;
  let nearestMeters = Number.POSITIVE_INFINITY;
  for (const [index, step] of route.entries()) {
    const point = startOf(step, pieces);
    for (const [otherIndex, positions] of ends.entries()) {
      if (otherIndex === routeIndex) continue;
      for (const position of positions) {
        const meters = lengthMeters([[point, position]]);
        if (meters < nearestMeters) {
          start = index;
          nearestMeters = meters;
        }
      }
    }
  }
  return start;
}

function sectionAlong(route: RouteStep[], pieces: Piece[]): ElevationSection {
  const coordinates: Position[] = [];
  for (const { piece, reversed } of route) {
    const line = reversed
      ? [...pieces[piece].coordinates].reverse()
      : pieces[piece].coordinates;
    // Both pieces include the junction. Keep one sample at that coordinate.
    for (let index = coordinates.length ? 1 : 0; index < line.length; index++) {
      coordinates.push(line[index]);
    }
  }
  return {
    coordinates,
    firstPart: pieces[route[0].piece].part,
    lastPart: pieces[route[route.length - 1].piece].part,
  };
}

function startOf({ piece, reversed }: RouteStep, pieces: Piece[]): Position {
  const { coordinates } = pieces[piece];
  return reversed ? coordinates[coordinates.length - 1] : coordinates[0];
}

function oppositeOf({ piece, reversed }: RouteStep): RouteStep {
  return { piece, reversed: !reversed };
}

function keyOf([lng, lat]: Position): string {
  return `${lng},${lat}`;
}
