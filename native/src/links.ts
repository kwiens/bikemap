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

/** The query parameter that carries a launch action. */
const LAUNCH_ACTION_PARAM = 'action';

/** The link a shortcut opens, in the app's own scheme. */
export function shortcutLink(scheme: string, action: LaunchAction): string {
  return `${scheme}:///?${LAUNCH_ACTION_PARAM}=${action}`;
}

/**
 * `url` without its launch action, for a WebView that is started again at a
 * page that has already loaded once. The page removes `?action=` from its own
 * address when it acts on it, but the app's copy of the start URL keeps it,
 * and a WebView restarted there (after its web process died) would run the
 * action again: a second Record shortcut ride. Every other part of the URL
 * is kept as written.
 *
 * Plain string work rather than `URL`: React Native's `URL` is a partial
 * polyfill that rewrites some URLs it is given.
 */
export function withoutLaunchAction(url: string): string {
  const hashAt = url.indexOf('#');
  const beforeHash = hashAt === -1 ? url : url.slice(0, hashAt);
  const hash = hashAt === -1 ? '' : url.slice(hashAt);
  const queryAt = beforeHash.indexOf('?');
  if (queryAt === -1) return url;
  const pairs = beforeHash.slice(queryAt + 1).split('&');
  const kept = pairs.filter(
    (pair) => parameterName(pair) !== LAUNCH_ACTION_PARAM,
  );
  if (kept.length === pairs.length) return url;
  const query = kept.length > 0 ? `?${kept.join('&')}` : '';
  return `${beforeHash.slice(0, queryAt)}${query}${hash}`;
}

/**
 * Where a WebView that replaces one whose web process died starts: a link
 * that arrived meanwhile, otherwise the page the old one started at. Once
 * that page has loaded, it has acted on its launch action, so the action is
 * left out; a page that never loaded has not, and keeps it.
 */
export function restartUrl(
  startUrl: string,
  {
    pendingLink,
    hasStartUrlLoaded,
  }: {
    pendingLink: string | null;
    hasStartUrlLoaded: boolean;
  },
): string {
  if (pendingLink) return pendingLink;
  return hasStartUrlLoaded ? withoutLaunchAction(startUrl) : startUrl;
}

/** A query pair's name, decoded as `URLSearchParams` (and the page) would. */
function parameterName(pair: string): string {
  const name = pair.split('=', 1)[0].replace(/\+/g, ' ');
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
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
 * The files a launch hands the app to import: the file it was opened with,
 * and on Android any share that started it.
 *
 * An Android share is collected whatever the launch link says. A share
 * intent carries its file in `EXTRA_STREAM` and has no link of its own;
 * expo-sharing gives it `<scheme>://expo-sharing` while the activity is
 * created, but expo-linking has already read the intent (it is registered
 * first), so a cold start reports no launch link at all. A launch link that
 * did name the share changes nothing: `takeSharedFileUris` hands each share
 * over once and is empty when there is none (and on iOS).
 */
export function launchFileUris(
  launch: IncomingLink | null,
  takeSharedFileUris: () => string[],
): string[] {
  const opened = launch?.kind === 'file' ? [launch.uri] : [];
  return [...opened, ...takeSharedFileUris()];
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
