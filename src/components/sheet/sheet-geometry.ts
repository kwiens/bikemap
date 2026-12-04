/**
 * Geometry of the phone bottom sheets: the height each snap point shows and
 * the `translateY` that shows it. Pure, so the layout rules are testable
 * without a browser; the motion itself is in `@/utils/sheet-physics`.
 */

/** Px of map left above a fully open sheet: the corner buttons live there. */
const FULL_TOP_GAP_PX = 72;
/** Px of sheet below the screen edge, for overshoot and rubber-banding. */
export const SHEET_OVERHANG_PX = 160;

/** Px a closed sheet sits below the screen, so its shadow is hidden too. */
const CLOSED_OFFSET_PX = 24;

export const EMPTY_METRICS: SheetMetrics = {
  viewportHeight: 0,
  safeTop: 0,
  safeBottom: 0,
  headerHeight: 0,
  contentHeight: 0,
};

const SNAP_ORDER: readonly SheetSnap[] = ['peek', 'half', 'fit', 'full'];

/** Snap points from the lowest (least open) to the highest. */
export function orderedSnaps(points: readonly SheetSnap[]): SheetSnap[] {
  return SNAP_ORDER.filter((name) => points.includes(name));
}

export function lowestOf(points: readonly SheetSnap[]): SheetSnap {
  return orderedSnaps(points)[0];
}

export function highestSnap(points: readonly SheetSnap[]): SheetSnap {
  return orderedSnaps(points).at(-1) ?? points[0];
}

/** Visible height of the sheet at each snap. */
export function visibleHeight(snap: SheetSnap, m: SheetMetrics): number {
  const full = m.viewportHeight - m.safeTop - FULL_TOP_GAP_PX;
  const peek = m.headerHeight + m.safeBottom;
  switch (snap) {
    case 'peek':
      return Math.min(full, peek);
    case 'half':
      return Math.min(full, Math.max(peek, Math.round(m.viewportHeight / 2)));
    case 'fit':
      return Math.min(full, peek + m.contentHeight);
    case 'full':
      return full;
  }
}

/** The sheet's translateY at a snap (or off the bottom of the screen). */
export function yFor(snap: SheetSnap | 'closed', m: SheetMetrics): number {
  if (snap === 'closed') return m.viewportHeight + CLOSED_OFFSET_PX;
  return m.viewportHeight - visibleHeight(snap, m);
}

export function sheetHeight(m: SheetMetrics): number {
  return visibleHeight('full', m) + SHEET_OVERHANG_PX;
}

export function sameMetrics(a: SheetMetrics, b: SheetMetrics): boolean {
  return (
    a.viewportHeight === b.viewportHeight &&
    a.safeTop === b.safeTop &&
    a.safeBottom === b.safeBottom &&
    a.headerHeight === b.headerHeight &&
    a.contentHeight === b.contentHeight
  );
}

/**
 * The vertical translation in a computed `transform`: browsers report a
 * `matrix()` or `matrix3d()`; jsdom echoes the `translate3d()` we set.
 */
export function translateYOf(transform: string): number {
  const values = /\(([^)]*)\)/
    .exec(transform)?.[1]
    .split(',')
    .map((value) => parseFloat(value));
  if (!values) return 0;
  if (transform.startsWith('matrix3d')) return values[13] ?? 0;
  if (transform.startsWith('matrix')) return values[5] ?? 0;
  if (transform.startsWith('translate')) return values[1] ?? 0;
  return 0;
}

export type SheetSnap = 'peek' | 'half' | 'fit' | 'full';

export interface SheetMetrics {
  viewportHeight: number;
  safeTop: number;
  safeBottom: number;
  headerHeight: number;
  contentHeight: number;
}
