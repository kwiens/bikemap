import { describe, expect, it } from 'vitest';
import { safeFilename } from './share-filename';

describe('safeFilename', () => {
  it('keeps an ordinary name', () => {
    expect(safeFilename('Raccoon Mountain.gpx')).toBe('Raccoon Mountain.gpx');
  });

  it.each([
    ['../../etc/passwd', 'passwd'],
    ['..\\..\\secrets.txt', 'secrets.txt'],
    ['/absolute/ride.gpx', 'ride.gpx'],
    ['.hidden.gpx', 'hidden.gpx'],
    ['ride:"2026"?.gpx', 'ride2026.gpx'],
    ['a\u0000b\u001f.gpx', 'ab.gpx'],
  ])('reduces %j to a bare file name', (input, expected) => {
    expect(safeFilename(input)).toBe(expected);
  });

  it.each(['', '   ', '..', '/', '???'])('falls back for %j', (input) => {
    expect(safeFilename(input)).toBe('export');
  });

  it('shortens a long name but keeps its extension', () => {
    const name = safeFilename(`${'a'.repeat(300)}.gpx`);
    expect(name.length).toBeLessThanOrEqual(80);
    expect(name.endsWith('.gpx')).toBe(true);
  });
});
