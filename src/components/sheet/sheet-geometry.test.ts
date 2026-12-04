import { describe, expect, it } from 'vitest';
import {
  highestSnap,
  lowestOf,
  orderedSnaps,
  sheetHeight,
  translateYOf,
  visibleHeight,
  yFor,
  type SheetMetrics,
} from './sheet-geometry';

// An 812 px phone with a notch and a home indicator.
const PHONE: SheetMetrics = {
  viewportHeight: 812,
  safeTop: 44,
  safeBottom: 34,
  headerHeight: 76,
  contentHeight: 150,
};

describe('sheet geometry', () => {
  it('peeks at the header plus the home-indicator inset', () => {
    expect(visibleHeight('peek', PHONE)).toBe(110);
    expect(yFor('peek', PHONE)).toBe(702);
  });

  it('opens half the viewport, and never less than the peek', () => {
    expect(visibleHeight('half', PHONE)).toBe(406);
    const tall = { ...PHONE, viewportHeight: 200 };
    expect(visibleHeight('half', tall)).toBe(
      Math.min(visibleHeight('full', tall), 110),
    );
  });

  it('stops short of the corner buttons when full', () => {
    expect(visibleHeight('full', PHONE)).toBe(812 - 44 - 72);
    expect(yFor('full', PHONE)).toBe(44 + 72);
  });

  it('fits its content, up to full', () => {
    expect(visibleHeight('fit', PHONE)).toBe(76 + 150 + 34);
    const long = { ...PHONE, contentHeight: 5000 };
    expect(visibleHeight('fit', long)).toBe(visibleHeight('full', long));
  });

  it('closes fully below the screen, shadow included', () => {
    expect(yFor('closed', PHONE)).toBeGreaterThan(812);
  });

  it('is tall enough to show nothing beneath it when stretched', () => {
    expect(sheetHeight(PHONE)).toBeGreaterThan(visibleHeight('full', PHONE));
  });

  it('orders snap points from least to most open', () => {
    expect(orderedSnaps(['full', 'peek', 'half'])).toEqual([
      'peek',
      'half',
      'full',
    ]);
    expect(lowestOf(['fit', 'peek'])).toBe('peek');
    expect(highestSnap(['fit', 'peek'])).toBe('fit');
  });
});

describe('translateYOf', () => {
  it('reads the browser’s computed matrices', () => {
    expect(translateYOf('matrix(1, 0, 0, 1, 0, 406)')).toBe(406);
    expect(
      translateYOf(
        'matrix3d(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 72.5, 0, 1)',
      ),
    ).toBe(72.5);
  });

  it('reads a translate3d (jsdom) and treats none as zero', () => {
    expect(translateYOf('translate3d(0px, 734px, 0px)')).toBe(734);
    expect(translateYOf('none')).toBe(0);
    expect(translateYOf('')).toBe(0);
  });
});
