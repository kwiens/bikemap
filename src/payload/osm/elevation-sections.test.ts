import { describe, expect, it } from 'vitest';
import { elevationLayout } from './elevation-sections';

type Position = [number, number];

// About 90 m per 0.001° of longitude at this latitude.
const MAIN: Position[] = [
  [-85.0, 35.0],
  [-84.999, 35.0],
  [-84.998, 35.0],
  [-84.997, 35.0],
  [-84.996, 35.0],
];

describe('elevationLayout', () => {
  it('charts a single part as it is', () => {
    expect(elevationLayout([MAIN])).toEqual({
      branches: [],
      sections: [{ coordinates: MAIN, firstPart: 0, lastPart: 0 }],
    });
  });

  it('keeps a spur leaving the middle of the line off the chart', () => {
    // Mouse Creek Greenway Phase 3: the spur starts on a vertex partway along
    // the greenway and is stored after it.
    const spur: Position[] = [
      [-84.998, 35.0],
      [-84.998, 35.0005],
    ];
    const { branches, sections } = elevationLayout([MAIN, spur]);

    expect(sections).toHaveLength(1);
    expect(sections[0].coordinates).toEqual(MAIN);
    expect(branches).toEqual([spur]);
  });

  it('follows a spur that runs further than the rest of the line', () => {
    const spur: Position[] = [
      [-84.997, 35.0],
      [-84.997, 35.002],
    ];
    const { branches, sections } = elevationLayout([MAIN, spur]);

    expect(sections).toHaveLength(1);
    const charted = sections[0].coordinates;
    expect(charted[0]).toEqual(MAIN[0]);
    expect(charted.at(-1)).toEqual(spur[1]);
    expect(branches).toEqual([[MAIN[3], MAIN[4]]]);
  });

  it('charts through a short ramp crossing the start of the line', () => {
    // Brainard Levee: the main line starts on the middle vertex of a short
    // piece crossing it, so the ramp's far side leads onto the levee.
    const ramp: Position[] = [
      [-85.0, 34.9998],
      [-85.0, 35.0],
      [-85.0, 35.0008],
    ];
    const { branches, sections } = elevationLayout([ramp, MAIN]);

    expect(sections).toHaveLength(1);
    expect(sections[0].coordinates[0]).toEqual(ramp[2]);
    expect(sections[0].coordinates.at(-1)).toEqual(MAIN.at(-1));
    expect(branches).toEqual([[ramp[0], ramp[1]]]);
  });

  it('needs a shared point, not just a near one, to join a spur', () => {
    // Meets the line between vertices: without a shared coordinate it is a
    // separate path, so it stays a section of its own.
    const spur: Position[] = [
      [-84.9975, 35.0],
      [-84.9975, 35.0005],
    ];
    const { branches, sections } = elevationLayout([MAIN, spur]);

    expect(sections).toHaveLength(2);
    expect(branches).toEqual([]);
  });

  it('charts a loop made of two parts whole', () => {
    const north: Position[] = [
      [-85.0, 35.0],
      [-84.999, 35.001],
      [-84.998, 35.0],
    ];
    const south: Position[] = [
      [-84.998, 35.0],
      [-84.999, 34.999],
      [-85.0, 35.0],
    ];
    const { branches, sections } = elevationLayout([north, south]);

    expect(sections).toHaveLength(1);
    expect(sections[0].coordinates).toHaveLength(5);
    expect(branches).toEqual([]);
  });

  it('ignores parts too short to measure', () => {
    expect(elevationLayout([[[-85.0, 35.0]]])).toEqual({
      branches: [],
      sections: [],
    });
  });
});
