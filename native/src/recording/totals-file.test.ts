import { describe, expect, it } from 'vitest';
import {
  addFix,
  EMPTY_TOTALS,
  type RideTotals,
} from '@bikemap/platform/ride-totals';
import { parseRideTotals } from './totals-file';

describe('parseRideTotals', () => {
  it('reads back what was written', () => {
    const totals: RideTotals = addFix(
      EMPTY_TOTALS,
      1,
      {
        lng: -85.31,
        lat: 35,
        accuracy: 5,
        altitude: null,
        altitudeAccuracy: null,
        speed: 0,
        heading: null,
        timestamp: 1000,
      },
      [],
    );
    expect(parseRideTotals(JSON.parse(JSON.stringify(totals)))).toEqual(totals);
  });

  it('rejects anything malformed', () => {
    expect(parseRideTotals(undefined)).toBeNull();
    expect(
      parseRideTotals({ ...EMPTY_TOTALS, distanceMeters: 'far' }),
    ).toBeNull();
    expect(
      parseRideTotals({ ...EMPTY_TOTALS, lastPoint: { lat: 1 } }),
    ).toBeNull();
  });
});
