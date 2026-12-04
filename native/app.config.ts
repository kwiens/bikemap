// One codebase, one app per city. Two environment variables shape a build;
// eas.json sets them per profile, and they can be set by hand for a local
// `expo start`:
//
//   BIKEMAP_CITY      chattanooga (default) | bend
//   APP_VARIANT       development | preview | production (default)
//
// A third points a build at another deployment of the site (a Vercel preview,
// or the web dev server on your LAN) instead of the city's production URL:
//
//   BIKEMAP_SITE_URL=https://bikemap-git-my-branch.vercel.app
//
// Everything here is read at build / `expo start` time, never at runtime.

import type { ConfigContext, ExpoConfig } from 'expo/config';
import { withInfoPlist, type ConfigPlugin } from 'expo/config-plugins';
// Types only from ./cities (erased when Expo loads this file); the data is
// read as JSON, the one kind of import Expo's config reader resolves.
import type { City, CityId } from './cities';
import cityData from './cities.json';

type Variant = 'development' | 'preview' | 'production';

const CITIES: Record<CityId, City> = cityData;

interface SelectedCity extends City {
  id: CityId;
}

/** The logo tile's colour: behind the Android adaptive icon's mark. */
const ICON_BACKGROUND_COLOR = '#1a434e';

/**
 * expo-task-manager's plugin always adds the `fetch` background mode. The
 * app runs no background fetch, only a location task, and App Review asks
 * about background modes an app declares but does not use.
 */
const withoutBackgroundFetch: ConfigPlugin = (config) =>
  withInfoPlist(config, (plist) => {
    const modes = plist.modResults.UIBackgroundModes;
    if (Array.isArray(modes)) {
      plist.modResults.UIBackgroundModes = modes.filter(
        (mode) => mode !== 'fetch',
      );
    }
    return plist;
  });

const VARIANTS: readonly Variant[] = ['development', 'preview', 'production'];

function cityFromEnv(): SelectedCity {
  const id = process.env.BIKEMAP_CITY ?? 'chattanooga';
  if (!Object.hasOwn(CITIES, id)) {
    throw new Error(
      `BIKEMAP_CITY must be one of ${Object.keys(CITIES).join(', ')}; got "${id}"`,
    );
  }
  return { id: id as CityId, ...CITIES[id as CityId] };
}

function variantFromEnv(): Variant {
  const variant = process.env.APP_VARIANT ?? 'production';
  if (!VARIANTS.includes(variant as Variant)) {
    throw new Error(
      `APP_VARIANT must be one of ${VARIANTS.join(', ')}; got "${variant}"`,
    );
  }
  return variant as Variant;
}

/**
 * The domains the WebView may run a service worker for, as `WKAppBoundDomains`
 * (docs/guides/offline.md). WKWebView turns service workers off unless the
 * view limits navigation to app-bound domains, and registers one only for a
 * listed domain. WebKit reduces each entry to its registrable domain, so the
 * site's host also covers its `www.`/apex twin.
 *
 * Only for an https site: a service worker needs a secure origin anyway,
 * and the LAN dev server is a plain-http IP address that, unlisted, the
 * limit would refuse to load.
 */
function appBoundDomainsFor(siteUrl: string): string[] {
  const url = new URL(siteUrl);
  return url.protocol === 'https:' ? [url.hostname] : [];
}

function siteUrlFromEnv(city: City): string {
  const raw = process.env.BIKEMAP_SITE_URL;
  if (!raw) return city.url;
  const url = new URL(raw);
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error(`BIKEMAP_SITE_URL must be an http(s) URL; got "${raw}"`);
  }
  return url.origin;
}

export default ({ config }: ConfigContext): ExpoConfig =>
  // Applied around the whole config: `plugins` entries are names, and this
  // must also see the mode expo-task-manager's auto-applied plugin adds.
  withoutBackgroundFetch(appConfig(config));

function appConfig(config: ConfigContext['config']): ExpoConfig {
  const city = cityFromEnv();
  const variant = variantFromEnv();
  const siteUrl = siteUrlFromEnv(city);
  const appBoundDomains = appBoundDomainsFor(siteUrl);
  // The development build installs beside the store app instead of over it,
  // so it needs an identity of its own.
  const isDevelopment = variant === 'development';
  const name = isDevelopment ? `${city.name} Dev` : city.name;
  const bundleId = isDevelopment ? `${city.bundleId}.dev` : city.bundleId;
  const scheme = isDevelopment ? `${city.slug}-dev` : city.slug;
  const { easProjectId } = city;

  // Links to the site open the app only once the site can vouch for the
  // app (src/config/native-app-links.ts serves the files from the same
  // cities.json data). Store identities only: the development build has its
  // own bundle id, which the site does not list. The production host, never
  // BIKEMAP_SITE_URL: a preview deployment cannot vouch for a store app.
  const appLinkHost = new URL(city.url).hostname;
  const claimsIosLinks = !isDevelopment && Boolean(city.appleTeamId);
  const claimsAndroidLinks =
    !isDevelopment && (city.androidCertSha256?.length ?? 0) > 0;

  // The only location prompt: the app never asks for "Always". A ride keeps
  // recording with the screen off under "while using" (README "Background
  // ride recording"), so the string says so; App Review reads it.
  const locationPurpose = `${city.name} shows where you are on the map and records your rides, including while the screen is off.`;

  return {
    ...config,
    name,
    slug: city.slug,
    version: '1.0.0',
    scheme,
    platforms: ['ios', 'android'],
    // The page is responsive, and an iPad in split view cannot be held to
    // portrait anyway.
    orientation: 'default',
    // The site has one (light) theme; the status bar is styled to match.
    userInterfaceStyle: 'light',
    backgroundColor: city.themeColor,
    icon: './assets/icon.png',
    ios: {
      bundleIdentifier: bundleId,
      supportsTablet: true,
      // Only standard HTTPS: answers the export-compliance question once,
      // here, instead of on every TestFlight upload.
      config: { usesNonExemptEncryption: false },
      ...(claimsIosLinks && {
        associatedDomains: [`applinks:${appLinkHost}`],
      }),
      infoPlist: {
        NSLocationWhenInUseUsageDescription: locationPurpose,
        // The offline service worker (see `appBoundDomainsFor`). MapShell
        // limits navigation to these whenever the list is not empty.
        ...(appBoundDomains.length > 0 && {
          WKAppBoundDomains: appBoundDomains,
        }),
        // The web dev server on the LAN is plain http.
        ...(isDevelopment && {
          NSAppTransportSecurity: { NSAllowsLocalNetworking: true },
        }),
      },
    },
    android: {
      package: bundleId,
      adaptiveIcon: {
        backgroundColor: ICON_BACKGROUND_COLOR,
        foregroundImage: './assets/android-icon-foreground.png',
        monochromeImage: './assets/android-icon-monochrome.png',
      },
      // MapShell's back handling walks the page's history; the predictive
      // gesture would bypass it and leave the app instead.
      predictiveBackGestureEnabled: false,
      softwareKeyboardLayoutMode: 'resize',
      // Background ride recording runs as a location foreground service
      // (from the expo-location plugin below; Play reviews it, see README
      // "TestFlight and the stores"). Its notification is only shown on
      // Android 13+ once POST_NOTIFICATIONS is granted; the recording runs
      // either way.
      permissions: ['android.permission.POST_NOTIFICATIONS'],
      // A ride started in the foreground needs only "while using" with the
      // foreground service, so the app never asks for "Always". Blocked so
      // no library's manifest can add it: Play requires a separate
      // declaration and review for it.
      blockedPermissions: ['android.permission.ACCESS_BACKGROUND_LOCATION'],
      ...(claimsAndroidLinks && {
        intentFilters: [
          {
            action: 'VIEW',
            autoVerify: true,
            category: ['BROWSABLE', 'DEFAULT'],
            // Shared trail and route links: the home page with a query.
            data: [{ scheme: 'https', host: appLinkHost, path: '/' }],
          },
        ],
      }),
    },
    plugins: [
      [
        'expo-splash-screen',
        {
          image: './assets/splash-icon.png',
          imageWidth: 160,
          resizeMode: 'contain',
          backgroundColor: city.themeColor,
        },
      ],
      [
        'expo-location',
        {
          locationWhenInUsePermission: locationPurpose,
          // No "Always": see `locationPurpose`.
          locationAlwaysAndWhenInUsePermission: false,
          locationAlwaysPermission: false,
          // The compass comes through Core Location; nothing reads the
          // motion coprocessor.
          motionUsagePermission: false,
          // Ride recording with the screen off: UIBackgroundModes `location`
          // and the location foreground service. Not the background
          // permission (blocked above).
          isIosBackgroundLocationEnabled: true,
          isAndroidBackgroundLocationEnabled: false,
          isAndroidForegroundServiceEnabled: true,
        },
      ],
      // The lock-screen Live Activity while a ride records (README "Lock
      // screen while recording"): a widget extension target, an App Group
      // shared with it, and NSSupportsLiveActivities. iOS only; its Android
      // half is kept out of the build in package.json `expo.autolinking`.
      // No push updates: the app updates the activity itself.
      'expo-widgets',
      [
        'expo-build-properties',
        {
          // The web dev server on the LAN is plain http; store builds only
          // ever load https.
          android: { usesCleartextTraffic: isDevelopment },
        },
      ],
    ],
    // Over-the-air updates of this app's own JavaScript. Off until the city
    // has an EAS project; the site itself updates on every load regardless.
    ...(easProjectId && {
      updates: { url: `https://u.expo.dev/${easProjectId}` },
      // A JS update is only ever offered to builds with the same native code.
      runtimeVersion: { policy: 'fingerprint' },
    }),
    extra: {
      variant,
      site: {
        id: city.id,
        name: city.name,
        url: siteUrl,
        appBoundDomains,
        scheme,
        themeColor: city.themeColor,
      },
      ...(easProjectId && { eas: { projectId: easProjectId } }),
    },
  };
}
