import type { Field } from 'payload';
import { describe, expect, it } from 'vitest';
import {
  Routes,
  validateReverseArrowBounds,
  validateRouteGeometry,
} from './Routes';

describe('validateRouteGeometry', () => {
  it('accepts a drawable line', () => {
    expect(
      validateRouteGeometry({
        type: 'MultiLineString',
        coordinates: [
          [
            [-85.3, 35.0],
            [-85.31, 35.01],
          ],
        ],
      }),
    ).toBe(true);
  });

  it('rejects missing and invalid geometry', () => {
    expect(validateRouteGeometry(null)).toBe(
      'Route geometry must contain at least one line.',
    );
    expect(
      validateRouteGeometry({ type: 'Point', coordinates: [-85.3, 35] }),
    ).toContain('MultiLineString or LineString');
  });

  it('allows geometry to come from a linked trail', () => {
    expect(
      validateRouteGeometry(undefined, {
        siblingData: { geometrySource: 'trail' },
      }),
    ).toBe(true);
  });

  it('allows geometry to come from an explicit Studio layer', () => {
    expect(
      validateRouteGeometry(undefined, {
        siblingData: { geometrySource: 'studio' },
      }),
    ).toBe(true);
  });
});

describe('validateReverseArrowBounds', () => {
  it('accepts no boxes', () => {
    expect(validateReverseArrowBounds(null)).toBe(true);
    expect(validateReverseArrowBounds(undefined)).toBe(true);
  });

  it('accepts well-formed boxes', () => {
    expect(
      validateReverseArrowBounds([
        [-85.31, 35.04, -85.29, 35.06],
        [-85.2, 35.1, -85.1, 35.2],
      ]),
    ).toBe(true);
  });

  it('names the box that is wrong', () => {
    expect(
      validateReverseArrowBounds([
        [-85.31, 35.04, -85.29, 35.06],
        '-85.2, 35.1, oops',
      ]),
    ).toContain('Box 2');
    expect(
      validateReverseArrowBounds([[-85.29, 35.04, -85.31, 35.06]]),
    ).toContain('Box 1');
    expect(validateReverseArrowBounds({ west: -85 })).toContain('list');
  });
});

describe('Routes admin fields', () => {
  const fields = flatten(Routes.fields);
  const visible = (name: string, siblingData: Record<string, unknown>) => {
    const condition = fields.get(name)?.admin?.condition;
    return condition
      ? condition({}, siblingData, {
          blockData: {},
          operation: 'update',
          path: [],
          user: null,
        } as never)
      : true;
  };

  it('never renders the derived bounds', () => {
    expect(fields.get('bounds')?.admin?.hidden).toBe(true);
  });

  it('shows arrow controls only on a directional route', () => {
    expect(visible('reverseDirection', { isDirectional: false })).toBe(false);
    expect(visible('reverseDirection', { isDirectional: true })).toBe(true);
  });

  it('shows reverse arrow boxes only where they flip arrows', () => {
    expect(
      visible('reverseArrowBounds', {
        geometrySource: 'studio',
        isDirectional: false,
      }),
    ).toBe(false);
    expect(
      visible('reverseArrowBounds', {
        geometrySource: 'imported',
        isDirectional: true,
      }),
    ).toBe(false);
    expect(
      visible('reverseArrowBounds', {
        geometrySource: 'studio',
        isDirectional: true,
      }),
    ).toBe(true);
  });

  it('edits reverse arrow boxes without the CDN-loaded JSON editor', () => {
    expect(fields.get('reverseArrowBounds')?.admin?.components?.Field).toBe(
      '@/payload/components/BoundsListField#BoundsListField',
    );
  });
});

type AdminField = Field & {
  admin?: {
    components?: { Field?: unknown };
    condition?: (...args: unknown[]) => boolean;
    hidden?: boolean;
  };
  name?: string;
};

function flatten(list: Field[]): Map<string, AdminField> {
  const byName = new Map<string, AdminField>();
  for (const field of list as AdminField[]) {
    if (field.name) byName.set(field.name, field);
    if ('fields' in field && Array.isArray(field.fields)) {
      for (const [name, nested] of flatten(field.fields)) {
        byName.set(name, nested);
      }
    }
  }
  return byName;
}
