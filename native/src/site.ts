// Which city this build of the app wraps. app.config.ts picks it from
// BIKEMAP_CITY at build time and passes it through `extra`, so the same code
// ships as Bike Chatt and Ride Bend.

import Constants from 'expo-constants';
import { isUrlOnAnyOrigin, siteOriginsFor } from './bridge/origin';
import { siteUrlForLink } from './links';

export interface SiteConfig {
  id: 'chattanooga' | 'bend';
  name: string;
  /** The public site the WebView loads. No trailing slash. */
  url: string;
  /** The app's own URL scheme (`bikechatt://…`), without the colon. */
  scheme: string;
  /** Behind the status bar and home indicator, matching the site's theme. */
  themeColor: string;
}

const FALLBACK: SiteConfig = {
  id: 'chattanooga',
  name: 'Bike Chatt',
  url: 'https://www.bikechatt.com',
  scheme: 'bikechatt',
  themeColor: '#c3f44d',
};

export const site: SiteConfig =
  (Constants.expoConfig?.extra?.site as SiteConfig | undefined) ?? FALLBACK;

const siteOrigins = siteOriginsFor(site.url);

/** Whether `url` is on the site this app wraps. */
export function isSiteUrl(url: string): boolean {
  return isUrlOnAnyOrigin(url, siteOrigins);
}

/** The page to open for a link the OS handed to the app, or null when the
 *  link is not one of ours. */
export function sitePageForLink(link: string): string | null {
  return siteUrlForLink(link, { origins: siteOrigins, scheme: site.scheme });
}
