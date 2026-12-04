import type { PayloadHandler } from 'payload';
import { expirePublicTrailCache } from '@/payload/cache/public-trails';

/**
 * Expires the public trail cache for an admin.
 *
 *   POST /api/trails/expire-public-cache
 *   Authorization: JWT <token from POST /api/users/login>
 *
 * Bulk scripts save trails through Payload's Local API, outside any Next
 * request, so their writes cannot expire the cache themselves and the public
 * sidebar would keep serving old numbers for up to a day. They sign in as an
 * admin and call this once when they finish:
 * `pnpm cache:expire-trails -- --site-url=<site>`.
 *
 * Admin sign-in rather than a shared secret: the deployment's PAYLOAD_SECRET is
 * a sensitive Vercel variable that nobody can read back, while every operator
 * already has an admin account.
 */
export const expirePublicTrailCacheEndpoint: PayloadHandler = (req) => {
  if (req.user?.role !== 'admin') {
    return Response.json(
      { message: 'Sign in as an admin to expire the public trail cache.' },
      { status: 401 },
    );
  }

  expirePublicTrailCache();
  return Response.json({ message: 'Expired the public trail cache.' });
};
