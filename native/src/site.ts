// Which city this build of the app wraps. app.config.ts picks it from
// BIKEMAP_CITY at build time and passes it through `extra`, so the same code
// ships as Bike Chatt and Ride Bend.

import Constants from 'expo-constants';
import { Platform } from 'react-native';
import { CITIES, type CityId } from '../cities';
import { isUrlOnAnyOrigin, siteOriginsFor } from './bridge/origin';
import { incomingLink, siteUrlForLink, type IncomingLink } from './links';

export interface SiteConfig {
  id: CityId;
  name: string;
  /** The public site the WebView loads. No trailing slash. */
  url: string;
  /**
   * The iOS build's `WKAppBoundDomains`: the site's host when it is https,
   * otherwise empty. Non-empty means the WebView limits navigation to them,
   * which is what lets WKWebView run the site's offline service worker.
   */
  appBoundDomains: string[];
  /** The app's own URL scheme (`bikechatt://…`), without the colon. */
  scheme: string;
  /** Behind the status bar and home indicator, matching the site's theme. */
  themeColor: string;
}

/** Only for a bundle loaded without app.config's `extra` (it is always set
 *  in a build); the first city is as good as any. */
const FALLBACK: SiteConfig = {
  id: 'chattanooga',
  name: CITIES.chattanooga.name,
  url: CITIES.chattanooga.url,
  // Without the build's Info.plist entry, limiting navigation would refuse
  // the site itself.
  appBoundDomains: [],
  scheme: CITIES.chattanooga.slug,
  themeColor: CITIES.chattanooga.themeColor,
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

/** What a link the OS handed to the app asks for: a page, a file to
 *  import, or a share to collect. Null when it is not one of ours. */
export function incomingLinkFor(link: string): IncomingLink | null {
  return incomingLink(link, {
    origins: siteOrigins,
    scheme: site.scheme,
    platform: Platform.OS === 'ios' ? 'ios' : 'android',
  });
}
