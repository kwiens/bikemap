/**
 * Expires the public trail cache on request from a script.
 *
 *   POST /api/map/cache
 *   Authorization: Bearer <publicTrailCacheToken(PAYLOAD_SECRET)>
 *
 * Bulk scripts save trails through Payload's Local API, outside any Next
 * request, so their writes cannot expire the cache themselves and the public
 * sidebar would keep serving old numbers for up to a day. They call this once
 * when they finish: `pnpm cache:expire-trails -- --site-url=<site>`.
 *
 * Lives under /api/map rather than /api/cache so it can never shadow a Payload
 * collection's REST endpoint.
 */
import { NextResponse } from 'next/server';
import { expirePublicTrailCache } from '@/payload/cache/public-trails';
import { isValidPublicTrailCacheToken } from '@/payload/cache/public-trail-cache-token';

export async function POST(request: Request) {
  const secret = process.env.PAYLOAD_SECRET;
  if (!secret) {
    return NextResponse.json(
      { error: 'This deployment has no PAYLOAD_SECRET.' },
      { status: 503 },
    );
  }

  const token = /^Bearer (.+)$/.exec(
    request.headers.get('authorization') ?? '',
  )?.[1];
  if (!token || !isValidPublicTrailCacheToken(token, secret)) {
    return NextResponse.json(
      { error: 'A current token signed with PAYLOAD_SECRET is required.' },
      { status: 401 },
    );
  }

  expirePublicTrailCache();
  return NextResponse.json({ expired: true });
}
