import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  revalidateTag: vi.fn(),
}));

vi.mock('next/cache', () => ({ revalidateTag: mocks.revalidateTag }));

const {
  DEFER_PUBLIC_TRAIL_CACHE_EXPIRY,
  invalidatePublicTrailDataAfterChange,
  invalidatePublicTrailDataAfterDelete,
  invalidatePublicTrailSummariesAfterChange,
  invalidatePublicTrailSummariesAfterDelete,
  PUBLIC_TRAIL_GEOJSON_CACHE_TAG,
  PUBLIC_TRAIL_SUMMARIES_CACHE_TAG,
} = await import('./public-trails');

function hookArguments(context: Record<string, unknown> = {}) {
  return {
    context,
    doc: { id: 1 },
    req: {
      payload: {
        logger: { warn: vi.fn() },
      },
    },
  };
}

beforeEach(() => {
  mocks.revalidateTag.mockReset();
});

describe('public trail cache hooks', () => {
  it('expires summaries and geometry after a trail write or delete', () => {
    const change = hookArguments();
    const deletion = hookArguments();

    invalidatePublicTrailDataAfterChange(change as never);
    invalidatePublicTrailDataAfterDelete(deletion as never);

    expect(mocks.revalidateTag.mock.calls).toEqual([
      [PUBLIC_TRAIL_SUMMARIES_CACHE_TAG, { expire: 0 }],
      [PUBLIC_TRAIL_GEOJSON_CACHE_TAG, { expire: 0 }],
      [PUBLIC_TRAIL_SUMMARIES_CACHE_TAG, { expire: 0 }],
      [PUBLIC_TRAIL_GEOJSON_CACHE_TAG, { expire: 0 }],
    ]);
  });

  it('expires only summaries after vocabulary changes', () => {
    const change = hookArguments();
    const deletion = hookArguments();

    invalidatePublicTrailSummariesAfterChange(change as never);
    invalidatePublicTrailSummariesAfterDelete(deletion as never);

    expect(mocks.revalidateTag.mock.calls).toEqual([
      [PUBLIC_TRAIL_SUMMARIES_CACHE_TAG, { expire: 0 }],
      [PUBLIC_TRAIL_SUMMARIES_CACHE_TAG, { expire: 0 }],
    ]);
  });

  it('does not fail a content write when invalidation has no Next context', () => {
    const args = hookArguments();
    mocks.revalidateTag.mockImplementationOnce(() => {
      throw new Error('missing Next request context');
    });

    expect(invalidatePublicTrailDataAfterChange(args as never)).toBe(args.doc);
    expect(args.req.payload.logger.warn).toHaveBeenCalledOnce();
  });

  it('leaves the cache to the caller when a write defers it', () => {
    const args = hookArguments({ [DEFER_PUBLIC_TRAIL_CACHE_EXPIRY]: true });

    expect(invalidatePublicTrailDataAfterChange(args as never)).toBe(args.doc);
    expect(mocks.revalidateTag).not.toHaveBeenCalled();
    expect(args.req.payload.logger.warn).not.toHaveBeenCalled();
  });

  it('reports a script saving outside Next once, not once per row', () => {
    mocks.revalidateTag.mockImplementation(() => {
      throw new Error(
        'Invariant: static generation store missing in revalidateTag public-trail-summaries',
      );
    });
    const rows = [hookArguments(), hookArguments(), hookArguments()];

    for (const args of rows) {
      invalidatePublicTrailDataAfterChange(args as never);
    }

    const warnings = rows.flatMap(
      (args) => args.req.payload.logger.warn.mock.calls,
    );
    expect(warnings).toHaveLength(1);
    expect(String(warnings[0][0])).toMatch(/cache:expire-trails/);
  });
});
