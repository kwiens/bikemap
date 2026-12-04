import { describe, expect, it } from 'vitest';
import {
  releaseVelocity,
  resolveSnap,
  rubberband,
  springEasing,
} from './sheet-physics';

// A 800 px tall phone: full at 100, half at 400, peek at 720, closed at 800.
const POINTS = [
  { name: 'full', y: 100 },
  { name: 'half', y: 400 },
  { name: 'peek', y: 720 },
] as const;
const WITH_CLOSED = [...POINTS, { name: 'closed', y: 800 }] as const;

describe('resolveSnap', () => {
  it('settles on the nearest snap when released without momentum', () => {
    expect(resolveSnap(POINTS, 380, 0).name).toBe('half');
    expect(resolveSnap(POINTS, 230, 0).name).toBe('full');
    expect(resolveSnap(POINTS, 600, 0).name).toBe('peek');
  });

  it('projects momentum forward before choosing', () => {
    // 0.3 px/ms is below the flick threshold but projects 60 px further.
    expect(resolveSnap(POINTS, 530, 0.3).name).toBe('peek');
    expect(resolveSnap(POINTS, 530, 0).name).toBe('half');
  });

  it('moves a flick at least one snap in its direction', () => {
    // Barely moved off half, but flicked: the next snap up or down.
    expect(resolveSnap(POINTS, 395, -0.6).name).toBe('full');
    expect(resolveSnap(POINTS, 405, 0.6).name).toBe('peek');
  });

  it('lets a hard flick skip a snap', () => {
    expect(resolveSnap(POINTS, 700, -4).name).toBe('full');
  });

  it('never flicks against its direction', () => {
    // Just below full, flicked down: on to half, not back up to full.
    expect(resolveSnap(POINTS, 110, 0.5).name).toBe('half');
    // Stretched above full and flicked down: back onto full.
    expect(resolveSnap(POINTS, 80, 0.5).name).toBe('full');
    // Past the last snap in the flick's direction: stay on that snap.
    expect(resolveSnap(POINTS, 90, -2).name).toBe('full');
    expect(resolveSnap(POINTS, 760, 2).name).toBe('peek');
  });

  it('dismisses only past peek when a closed snap is offered', () => {
    expect(resolveSnap(WITH_CLOSED, 730, 0.8).name).toBe('closed');
    expect(resolveSnap(WITH_CLOSED, 770, 0).name).toBe('closed');
    expect(resolveSnap(WITH_CLOSED, 740, 0).name).toBe('peek');
  });
});

describe('releaseVelocity', () => {
  it('measures the last stretch of the drag', () => {
    const samples = [
      { timeMs: 0, y: 500 },
      { timeMs: 90, y: 500 }, // a pause, outside the window
      { timeMs: 140, y: 480 },
      { timeMs: 160, y: 460 },
      { timeMs: 180, y: 440 },
    ];
    expect(releaseVelocity(samples, 185)).toBeCloseTo(-1);
  });

  it('is zero when the finger rested before lifting', () => {
    const samples = [
      { timeMs: 0, y: 500 },
      { timeMs: 16, y: 450 },
    ];
    expect(releaseVelocity(samples, 200)).toBe(0);
  });

  it('is zero without movement', () => {
    expect(releaseVelocity([], 10)).toBe(0);
    expect(releaseVelocity([{ timeMs: 5, y: 3 }], 10)).toBe(0);
  });
});

describe('rubberband', () => {
  it('passes through inside the range', () => {
    expect(rubberband(300, 100, 720, 800)).toBe(300);
  });

  it('resists past either end, ever more', () => {
    const over = rubberband(0, 100, 720, 800);
    expect(over).toBeLessThan(100);
    expect(over).toBeGreaterThan(0);
    const further = rubberband(-400, 100, 720, 800);
    expect(100 - further).toBeGreaterThan(100 - over);
    // Never more than the dimension, however far the finger goes.
    expect(100 - rubberband(-1e6, 100, 720, 800)).toBeLessThan(800);
    expect(rubberband(820, 100, 720, 800)).toBeLessThan(820);
    expect(rubberband(820, 100, 720, 800)).toBeGreaterThan(720);
  });
});

describe('springEasing', () => {
  function samples(easing: string): number[] {
    return easing
      .replace(/^linear\(|\)$/g, '')
      .split(', ')
      .map(Number);
  }

  it('runs from 0 to 1 in a few hundred milliseconds', () => {
    const { easing, durationMs } = springEasing(300, 0);
    const values = samples(easing);
    expect(values[0]).toBe(0);
    expect(values.at(-1)).toBe(1);
    expect(durationMs).toBeGreaterThan(200);
    expect(durationMs).toBeLessThan(700);
  });

  it('starts at the finger speed', () => {
    const still = samples(springEasing(300, 0).easing);
    const flung = samples(springEasing(300, 2).easing);
    // A sheet released moving covers more ground in the first sample.
    expect(flung[1]).toBeGreaterThan(still[1]);
  });

  it('overshoots only a little when underdamped, never when critical', () => {
    const under = samples(springEasing(300, 3).easing);
    expect(Math.max(...under)).toBeGreaterThan(1);
    expect(Math.max(...under)).toBeLessThan(1.15);
    const critical = samples(springEasing(300, 3, 1).easing);
    expect(Math.max(...critical)).toBeLessThanOrEqual(1);
  });

  it('ignores momentum away from the target and zero distance', () => {
    expect(springEasing(300, -2).easing).toBe(springEasing(300, 0).easing);
    expect(samples(springEasing(0, 5).easing).at(-1)).toBe(1);
  });
});
