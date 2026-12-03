/**
 * Asks a running site to expire its public trail cache.
 *
 * Scripts save trails through Payload's Local API, outside the site's Next
 * server, so those saves cannot expire the cache that serves the public
 * sidebar's distance and climbing. Without this a deployment keeps showing the
 * old numbers for up to a day after a backfill or seed.
 *
 *   pnpm cache:expire-trails -- --site-url=https://bikechatt.com
 *
 * The request is signed with this machine's PAYLOAD_SECRET, which must be the
 * target deployment's. `pnpm backfill:elevation -- --site-url=...` calls the
 * same function when it finishes.
 */
import { pathToFileURL } from 'node:url';
import { publicTrailCacheToken } from '../src/payload/cache/public-trail-cache-token';

export async function expirePublicTrailCache(
  siteUrl: string,
  secret: string | undefined = process.env.PAYLOAD_SECRET,
): Promise<{ message: string; ok: boolean }> {
  if (!secret) {
    return { message: 'PAYLOAD_SECRET is not set.', ok: false };
  }

  const endpoint = new URL('/api/map/cache', siteUrl);
  try {
    const response = await fetch(endpoint, {
      headers: { authorization: `Bearer ${publicTrailCacheToken(secret)}` },
      method: 'POST',
    });
    if (response.ok) {
      return {
        message: `Expired the public trail cache at ${endpoint.origin}.`,
        ok: true,
      };
    }
    const detail =
      response.status === 401
        ? ' Is PAYLOAD_SECRET the one this deployment uses?'
        : '';
    return {
      message: `${endpoint.origin} refused to expire the public trail cache (HTTP ${response.status}).${detail}`,
      ok: false,
    };
  } catch (error) {
    return {
      message: `Could not reach ${endpoint.origin}: ${error instanceof Error ? error.message : String(error)}`,
      ok: false,
    };
  }
}

/** Reads `--site-url=<url>`, rejecting anything that is not an http(s) URL. */
export function parseSiteUrl(argv: string[]): string | null {
  const value = argv.find((arg) => arg.startsWith('--site-url='))?.slice(11);
  if (value === undefined) {
    return null;
  }
  const url = URL.canParse(value) ? new URL(value) : null;
  if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:')) {
    throw new Error(`--site-url must be an http(s) URL, not "${value}".`);
  }
  return url.origin;
}

async function main() {
  const siteUrl = parseSiteUrl(process.argv.slice(2));
  if (!siteUrl) {
    throw new Error('Pass --site-url=<the deployment to expire>.');
  }
  const result = await expirePublicTrailCache(siteUrl);
  console.info(result.message);
  process.exit(result.ok ? 0 : 1);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
