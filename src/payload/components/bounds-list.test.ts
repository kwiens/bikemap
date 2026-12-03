import { describe, expect, it } from 'vitest';
import { validateReverseArrowBounds } from '@/payload/collections/Routes';
import { formatBoundsList, parseBoundsList } from './bounds-list';

describe('parseBoundsList', () => {
  it('reads one box per line, with or without brackets', () => {
    expect(
      parseBoundsList(
        '[-85.31, 35.04, -85.29, 35.06]\n\n -85.2,35.1,-85.1,35.2 \n',
      ),
    ).toEqual([
      [-85.31, 35.04, -85.29, 35.06],
      [-85.2, 35.1, -85.1, 35.2],
    ]);
  });

  it('treats blank text as no boxes', () => {
    expect(parseBoundsList('  \n ')).toBeNull();
  });

  it('passes a bad line through so the validator can name it', () => {
    const parsed = parseBoundsList('[-85.31, 35.04, -85.29, 35.06]\n1, 2, x');
    expect(parsed).toEqual([[-85.31, 35.04, -85.29, 35.06], '1, 2, x']);
    expect(validateReverseArrowBounds(parsed)).toContain('Box 2');
  });

  it('round-trips what it formats', () => {
    const boxes = [
      [-85.31, 35.04, -85.29, 35.06],
      [-85.2, 35.1, -85.1, 35.2],
    ];
    expect(parseBoundsList(formatBoundsList(boxes))).toEqual(boxes);
    expect(formatBoundsList(null)).toBe('');
  });
});
