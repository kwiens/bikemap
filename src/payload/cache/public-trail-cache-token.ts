/**
 * Signs requests to expire the public trail cache from outside the site.
 *
 * Bulk scripts write trails through Payload's Local API, where `revalidateTag`
 * has no Next request to work in, so they ask the running site to expire the
 * cache instead. Anyone running such a script against a database already holds
 * that deployment's `PAYLOAD_SECRET` (Payload will not start without it), so the
 * token is an HMAC of it rather than a new secret to provision.
 *
 * The token carries its issue time so a captured one stops working within
 * {@link TOKEN_LIFETIME_MS}. All it can do is expire a cache, so that window
 * needs no replay protection beyond it.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';

const PURPOSE = 'expire-public-trail-cache';

/** How far a token's issue time may be from the server's clock, either way. */
export const TOKEN_LIFETIME_MS = 5 * 60_000;

export function publicTrailCacheToken(
  secret: string,
  nowMs: number = Date.now(),
): string {
  const issuedAtSeconds = Math.floor(nowMs / 1000);
  return `${issuedAtSeconds}.${signature(secret, issuedAtSeconds)}`;
}

export function isValidPublicTrailCacheToken(
  token: string,
  secret: string,
  nowMs: number = Date.now(),
): boolean {
  const match = /^(\d{1,12})\.([0-9a-f]{64})$/.exec(token);
  if (!match || !secret) {
    return false;
  }

  const issuedAtSeconds = Number(match[1]);
  if (Math.abs(nowMs - issuedAtSeconds * 1000) > TOKEN_LIFETIME_MS) {
    return false;
  }

  const expected = Buffer.from(signature(secret, issuedAtSeconds), 'hex');
  const received = Buffer.from(match[2], 'hex');
  return timingSafeEqual(expected, received);
}

function signature(secret: string, issuedAtSeconds: number): string {
  return createHmac('sha256', secret)
    .update(`${PURPOSE}:${issuedAtSeconds}`)
    .digest('hex');
}
