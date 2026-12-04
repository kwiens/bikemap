import { revalidateTag } from 'next/cache';
import type {
  CollectionAfterChangeHook,
  CollectionAfterDeleteHook,
  PayloadRequest,
} from 'payload';

export const PUBLIC_TRAIL_SUMMARIES_CACHE_TAG = 'public-trail-summaries';
export const PUBLIC_TRAIL_GEOJSON_CACHE_TAG = 'public-trail-geojson';
export const PUBLIC_TRAIL_CACHE_REVALIDATE_SECONDS = 24 * 60 * 60;

/**
 * Part of every public trail cache key. Data migrations write trail rows with
 * raw SQL, which skips the invalidation hooks below, and the Data Cache outlives
 * a deploy. Set this to the name of any migration that changes trail rows so
 * the new build misses the old entries instead of serving pre-migration data
 * until the daily TTL.
 */
export const PUBLIC_TRAIL_CACHE_DATA_VERSION =
  '20261203_234102_refresh_chattanooga_elevation_branches';

/**
 * Set on a write's `context` to leave the cache alone. For bulk scripts, which
 * expire it once at the end instead (see `scripts/expire-public-trail-cache.ts`).
 */
export const DEFER_PUBLIC_TRAIL_CACHE_EXPIRY = 'deferPublicTrailCacheExpiry';

/**
 * Expires every public trail cache entry. Throws outside a Next request, so
 * only the site itself can call it; scripts go through
 * `POST /api/trails/expire-public-cache`.
 */
export function expirePublicTrailCache(): void {
  for (const tag of [
    PUBLIC_TRAIL_SUMMARIES_CACHE_TAG,
    PUBLIC_TRAIL_GEOJSON_CACHE_TAG,
  ]) {
    revalidateTag(tag, { expire: 0 });
  }
}

/**
 * Next's message when `revalidateTag` runs outside a request — every save made
 * by a script through Payload's Local API. Matched so a bulk run reports it
 * once rather than once per row; any other failure is still logged each time.
 */
const OUTSIDE_NEXT_MESSAGE = /static generation store missing/i;
let reportedOutsideNext = false;

function expireTags(
  tags: string[],
  req: PayloadRequest,
  context: Record<string, unknown> | undefined,
): void {
  if (context?.[DEFER_PUBLIC_TRAIL_CACHE_EXPIRY]) {
    return;
  }
  try {
    // Callers pass only the summary tag or the two public trail cache tags.
    for (const tag of tags) {
      // A content write should make the next public read fresh. The normal
      // cache remains aggressive; only the first read after an edit refills it.
      revalidateTag(tag, { expire: 0 });
    }
  } catch (error) {
    // A failed invalidation must not roll back the content write; the cached
    // reads also have a daily TTL as a backstop.
    const isOutsideNext =
      error instanceof Error && OUTSIDE_NEXT_MESSAGE.test(error.message);
    if (isOutsideNext && reportedOutsideNext) {
      return;
    }
    reportedOutsideNext ||= isOutsideNext;
    req.payload.logger.warn(
      isOutsideNext
        ? 'Saved outside the Next server, so the public trail cache was not ' +
            'expired; a deployed site can serve the old trail data for up to ' +
            'a day. Expire it with `pnpm cache:expire-trails -- --site-url=<site>`.'
        : {
            err: error,
            msg: `Could not invalidate public trail cache tags: ${tags.join(', ')}`,
          },
    );
  }
}

export const invalidatePublicTrailDataAfterChange: CollectionAfterChangeHook =
  ({ context, doc, req }) => {
    expireTags(
      [PUBLIC_TRAIL_SUMMARIES_CACHE_TAG, PUBLIC_TRAIL_GEOJSON_CACHE_TAG],
      req,
      context,
    );
    return doc;
  };

export const invalidatePublicTrailDataAfterDelete: CollectionAfterDeleteHook =
  ({ context, doc, req }) => {
    expireTags(
      [PUBLIC_TRAIL_SUMMARIES_CACHE_TAG, PUBLIC_TRAIL_GEOJSON_CACHE_TAG],
      req,
      context,
    );
    return doc;
  };

export const invalidatePublicTrailSummariesAfterChange: CollectionAfterChangeHook =
  ({ context, doc, req }) => {
    expireTags([PUBLIC_TRAIL_SUMMARIES_CACHE_TAG], req, context);
    return doc;
  };

export const invalidatePublicTrailSummariesAfterDelete: CollectionAfterDeleteHook =
  ({ context, doc, req }) => {
    expireTags([PUBLIC_TRAIL_SUMMARIES_CACHE_TAG], req, context);
    return doc;
  };
