/** Whether `url` has exactly `origin` — never a prefix match, which would
 *  also admit `https://bikechatt.com.example.net`. */
export function isUrlOnOrigin(url: string, origin: string): boolean {
  return isUrlOnAnyOrigin(url, [origin]);
}

export function isUrlOnAnyOrigin(
  url: string,
  origins: readonly string[],
): boolean {
  try {
    return origins.includes(new URL(url).origin);
  } catch {
    return false;
  }
}

const IPV4_ADDRESS = /^\d{1,3}(\.\d{1,3}){3}$/;

/**
 * The origins that are the site at `siteUrl`: its own, and the same host
 * with or without `www.`. Production answers on one and redirects the other
 * (which way round is a hosting setting, and has been both), so a WebView
 * that only trusted the configured one would treat its own site's redirect
 * as an external link.
 *
 * A development host (an IP address, `localhost`, a bare machine name) has
 * no `www.` twin.
 */
export function siteOriginsFor(siteUrl: string): string[] {
  const url = new URL(siteUrl);
  const origins = [url.origin];
  const { hostname } = url;
  const hasTwin =
    hostname.includes('.') &&
    !IPV4_ADDRESS.test(hostname) &&
    !hostname.startsWith('[') &&
    !hostname.endsWith('.localhost');
  if (hasTwin) {
    const twin = new URL(url.origin);
    twin.hostname = hostname.startsWith('www.')
      ? hostname.slice('www.'.length)
      : `www.${hostname}`;
    origins.push(twin.origin);
  }
  return origins;
}
