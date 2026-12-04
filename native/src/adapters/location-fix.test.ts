import { describe, expect, it } from 'vitest';
import {
  UNKNOWN_ACCURACY_METERS,
  toFix,
  type NativeLocation,
} from './location-fix';

function location(coords: Partial<NativeLocation['coords']>): NativeLocation {
  return {
    timestamp: 1_700_000_000_000,
    coords: {
      latitude: 35.05,
      longitude: -85.31,
      altitude: 200,
      accuracy: 5,
      altitudeAccuracy: 3,
      heading: 90,
      speed: 4,
      ...coords,
    },
  };
}

describe('toFix', () => {
  it('maps a complete reading field for field', () => {
    expect(toFix(location({}))).toEqual({
      lng: -85.31,
      lat: 35.05,
      accuracy: 5,
      altitude: 200,
      altitudeAccuracy: 3,
      speed: 4,
      heading: 90,
      timestamp: 1_700_000_000_000,
    });
  });

  it('reports the platforms’ -1 "unknown" as null', () => {
    const fix = toFix(location({ speed: -1, heading: -1 }));
    expect(fix.speed).toBeNull();
    expect(fix.heading).toBeNull();
  });

  it('never lets an unknown accuracy read as a perfect fix', () => {
    expect(toFix(location({ accuracy: null })).accuracy).toBe(
      UNKNOWN_ACCURACY_METERS,
    );
    expect(toFix(location({ accuracy: -1 })).accuracy).toBe(
      UNKNOWN_ACCURACY_METERS,
    );
    // Android: a fix with no accuracy reports 0.
    expect(toFix(location({ accuracy: 0 })).accuracy).toBe(
      UNKNOWN_ACCURACY_METERS,
    );
  });

  it('drops an altitude iOS has marked invalid', () => {
    const fix = toFix(location({ altitude: 0, altitudeAccuracy: -1 }));
    expect(fix.altitude).toBeNull();
    expect(fix.altitudeAccuracy).toBeNull();
  });

  it('drops the 0 m altitude Android reports for a fix that has none', () => {
    const fix = toFix(location({ altitude: 0, altitudeAccuracy: 0 }));
    expect(fix.altitude).toBeNull();
    expect(fix.altitudeAccuracy).toBeNull();
  });

  it('keeps an altitude whose accuracy is merely unknown', () => {
    const fix = toFix(location({ altitude: 180, altitudeAccuracy: null }));
    expect(fix.altitude).toBe(180);
    expect(fix.altitudeAccuracy).toBeNull();
  });

  it('survives the JSON bridge', () => {
    const fix = toFix(location({ accuracy: null, speed: -1 }));
    expect(JSON.parse(JSON.stringify(fix))).toEqual(fix);
  });
});
