// Links the OS hands to the app: its own scheme (`bikechatt://trail/x`) and,
// once universal/app links are set up, https links to the site itself. Both
// become a page on the site for the WebView to open. Files opened with the
// app arrive as links too, and so do the home-screen shortcuts.

import type { LaunchAction } from '@bikemap/platform/native/protocol';
import shortcutData from '../shortcuts.json';

export interface LinkTarget {
  /** Every origin that is the site (see `siteOriginsFor`). The first is the
   *  one custom-scheme links are opened on. */
  origins: readonly string[];
  /** The app's URL scheme, without the colon. */
  scheme: string;
}

const DEV_LAUNCHER_HOST = 'expo-development-client';
/** expo-sharing reopens the app with `<scheme>://expo-sharing` when a file
 *  is shared to it on Android; the file itself comes from the module. */
const SHARE_INTENT_HOST = 'expo-sharing';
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
  if (url.hostname === SHARE_INTENT_HOST) return null;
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

// ---------------------------------------------------------------------------
// Home-screen shortcuts. Each opens the map with `?action=`, which the page
// acts on once (src/utils/launch-action.ts in the web app). app.config.ts
// builds the Android shortcuts and the iOS quick actions from the same file.

export interface Shortcut {
  /** One of the page's launch actions (`LAUNCH_ACTIONS` in the protocol);
   *  links.test.ts checks shortcuts.json against that list. */
  action: LaunchAction;
  title: string;
  /** SF Symbol for the iOS quick action. */
  iosSymbol: string;
  /** Drawable name for the Android shortcut. */
  androidIcon: string;
}

export const SHORTCUTS = shortcutData as readonly Shortcut[];

/** The link a shortcut opens, in the app's own scheme. */
export function shortcutLink(scheme: string, action: LaunchAction): string {
  return `${scheme}:///?action=${action}`;
}

// ---------------------------------------------------------------------------
// Everything the OS can hand the app as a link.

export type IncomingLink =
  | { kind: 'page'; url: string }
  /** A file opened with the app: a `content:` URI on Android, a copy in the
   *  app's own Documents/Inbox on iOS. */
  | { kind: 'file'; uri: string }
  /** A file shared to the app on Android: read it from expo-sharing. */
  | { kind: 'share' };

/**
 * What an incoming link asks for, or null when it is not ours.
 *
 * File links are platform-bound: Android hands files to other apps as
 * `content:` URIs (a `file:` URI from another app would name a path, and
 * could name this app's own private files), and iOS opens a document by
 * copying it into the app's container and passing a `file:` URL.
 */
export function incomingLink(
  link: string,
  target: LinkTarget & { platform: 'ios' | 'android' },
): IncomingLink | null {
  const scheme = link.slice(0, Math.max(0, link.indexOf(':'))).toLowerCase();
  if (scheme === 'content') {
    return target.platform === 'android' ? { kind: 'file', uri: link } : null;
  }
  if (scheme === 'file') {
    return target.platform === 'ios' && isInboxFile(link)
      ? { kind: 'file', uri: link }
      : null;
  }
  if (scheme === target.scheme.toLowerCase()) {
    try {
      if (new URL(link).hostname === SHARE_INTENT_HOST) {
        return target.platform === 'android' ? { kind: 'share' } : null;
      }
    } catch {
      return null;
    }
  }
  const url = siteUrlForLink(link, target);
  return url ? { kind: 'page', url } : null;
}

/**
 * iOS copies a document it opens in an app into that app's
 * `Documents/Inbox/`. Nothing else is read: a `file:` link built by another
 * app could name any path inside this one.
 */
function isInboxFile(link: string): boolean {
  let path: string;
  try {
    path = decodeURIComponent(new URL(link).pathname);
  } catch {
    return false;
  }
  return (
    /\/Documents\/Inbox\/[^/]+$/.test(path) && !path.split('/').includes('..')
  );
}
