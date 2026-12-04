// Whether the browser engine inside the WebView can run the site.
//
// The app installs on more devices than the site supports. React Native's
// floor is iOS 15.1 and Android 7 (API 24), while the site is compiled for
// Next.js's default targets, Chrome 111 and Safari 16.4
// (node_modules/next/dist/shared/lib/modern-browserslist-target.js), and
// Mapbox GL JS needs WebGL2 on top. Below them the page fails in ways the
// rider cannot read: a blank map, or a map with nothing on it.
//
// iOS's engine is WebKit at the OS's version, so the OS version decides.
// Android's is the System WebView, which updates through the Play Store on
// its own schedule, so its Chromium version (in the user agent) decides and
// the Android version says nothing. The iFixit app reports the same number
// for the same reason (its webview-engine-version.ts); here the rider is
// told, because the fix is theirs to make.

/** Chrome 111: the oldest the site's build targets. */
export const MIN_ANDROID_WEBVIEW_CHROME = 111;

/** Safari 16.4, which ships with iOS 16.4. */
export const MIN_IOS_VERSION: readonly [number, number] = [16, 4];

/** The Play Store listing of Android System WebView. */
export const ANDROID_WEBVIEW_STORE_URLS = [
  'market://details?id=com.google.android.webview',
  'https://play.google.com/store/apps/details?id=com.google.android.webview',
] as const;

export type EngineCheck =
  | { isSupported: true }
  | {
      isSupported: false;
      /** What the rider has to update. */
      component: 'android-webview' | 'ios';
      current: string;
      required: string;
    };

interface EngineFacts {
  os: string;
  /** `Platform.Version`: a number on Android, a string like "16.3.1" on iOS. */
  osVersion: string | number;
  /** The WebView's `navigator.userAgent`, from the document-start message. */
  userAgent: string;
}

/**
 * Decide from what the platform and the page report. Anything that cannot
 * be read counts as supported: a check that cannot tell must never stand
 * between a rider and a map that may well work.
 */
export function checkWebViewEngine({
  os,
  osVersion,
  userAgent,
}: EngineFacts): EngineCheck {
  if (os === 'android') {
    const chrome = chromeMajorVersion(userAgent);
    if (chrome === null || chrome >= MIN_ANDROID_WEBVIEW_CHROME) {
      return { isSupported: true };
    }
    return {
      isSupported: false,
      component: 'android-webview',
      current: String(chrome),
      required: String(MIN_ANDROID_WEBVIEW_CHROME),
    };
  }
  if (os === 'ios') {
    const version = parseVersion(String(osVersion));
    if (version === null || !isOlder(version, MIN_IOS_VERSION)) {
      return { isSupported: true };
    }
    return {
      isSupported: false,
      component: 'ios',
      current: version.join('.'),
      required: MIN_IOS_VERSION.join('.'),
    };
  }
  return { isSupported: true };
}

/** `Chrome/120.0.6099.230` → 120. Null without a Chrome token. */
export function chromeMajorVersion(userAgent: string): number | null {
  const match = /\bChrome\/(\d+)\./.exec(userAgent);
  return match ? Number(match[1]) : null;
}

function parseVersion(text: string): [number, number] | null {
  const match = /^(\d+)(?:\.(\d+))?/.exec(text);
  if (!match) return null;
  return [Number(match[1]), Number(match[2] ?? 0)];
}

function isOlder(
  [major, minor]: readonly [number, number],
  [minMajor, minMinor]: readonly [number, number],
): boolean {
  return major < minMajor || (major === minMajor && minor < minMinor);
}
