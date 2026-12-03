// Links the OS hands to the app: its own scheme (`bikechatt://trail/x`) and,
// once universal/app links are set up, https links to the site itself. Both
// become a page on the site for the WebView to open.

export interface LinkTarget {
  /** Every origin that is the site (see `siteOriginsFor`). The first is the
   *  one custom-scheme links are opened on. */
  origins: readonly string[];
  /** The app's URL scheme, without the colon. */
  scheme: string;
}

const DEV_LAUNCHER_HOST = 'expo-development-client';
const DEV_LAUNCHER_PARAM_PREFIX = '__expo_';

/**
 * The site URL for an incoming link, or null when the link is not ours.
 *
 * A custom-scheme link carries only a path, query and hash; it can never
 * name a host, so nothing handed to the app this way can point the WebView
 * (and with it the bridge) at another site.
 */
export function siteUrlForLink(
  link: string,
  target: LinkTarget,
): string | null {
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return null;
  }

  // A development build is launched through the app's own scheme, with the
  // dev server to load in a reserved `__expo_*` parameter (or, before SDK 58,
  // on a reserved host). Those are the launcher's, not a page to open.
  if (url.hostname === DEV_LAUNCHER_HOST) return null;
  for (const name of url.searchParams.keys()) {
    if (name.startsWith(DEV_LAUNCHER_PARAM_PREFIX)) return null;
  }

  if (url.protocol === 'https:' || url.protocol === 'http:') {
    return target.origins.includes(url.origin) ? url.href : null;
  }

  if (url.protocol !== `${target.scheme.toLowerCase()}:`) return null;
  // `bikechatt://trail/x` parses with `trail` as the host; `bikechatt:///x`
  // and `bikechatt:x` do not. Rebuild the path from whichever parts exist.
  const rest = link.slice(link.indexOf(':') + 1).replace(/^\/+/, '');
  const [origin] = target.origins;
  let page: URL;
  try {
    page = new URL(`/${rest}`, origin);
  } catch {
    return null;
  }
  // `//host/path` after the scheme was stripped above, but a backslash or an
  // encoded form must not smuggle a host in either.
  return page.origin === origin ? page.href : null;
}
