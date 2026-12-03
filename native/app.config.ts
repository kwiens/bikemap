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

type CityId = 'chattanooga' | 'bend';
type Variant = 'development' | 'preview' | 'production';

interface City {
  id: CityId;
  name: string;
  /** The Expo project slug, and the app's URL scheme. */
  slug: string;
  /**
   * Production site, as it answers after redirects (the apex domains
   * redirect to `www`). No trailing slash.
   */
  url: string;
  /**
   * The iOS bundle identifier and Android package. Permanent once an app is
   * published under it: changing it later means a new store listing.
   */
  bundleId: string;
  /** Behind the status bar and the splash, matching the site's theme. */
  themeColor: string;
  /**
   * The EAS project this city builds under, from `eas init` (see README).
   * Each city is its own project so their builds, credentials and updates
   * never mix.
   */
  easProjectId?: string;
}

const CITIES: Record<CityId, City> = {
  chattanooga: {
    id: 'chattanooga',
    name: 'Bike Chatt',
    slug: 'bikechatt',
    url: 'https://www.bikechatt.com',
    bundleId: 'com.bikechatt.app',
    themeColor: '#c3f44d',
    // @bikemap/bikechatt
    easProjectId: 'a475c81a-17e5-4bec-bc5b-60b110b3f857',
  },
  bend: {
    id: 'bend',
    name: 'Ride Bend',
    slug: 'ridebend',
    url: 'https://www.ridebend.org',
    bundleId: 'org.ridebend.app',
    themeColor: '#c3f44d',
  },
};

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

function cityFromEnv(): City {
  const id = process.env.BIKEMAP_CITY ?? 'chattanooga';
  const city = CITIES[id as CityId];
  if (!city) {
    throw new Error(
      `BIKEMAP_CITY must be one of ${Object.keys(CITIES).join(', ')}; got "${id}"`,
    );
  }
  return city;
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
  // The development build installs beside the store app instead of over it,
  // so it needs an identity of its own.
  const isDevelopment = variant === 'development';
  const name = isDevelopment ? `${city.name} Dev` : city.name;
  const bundleId = isDevelopment ? `${city.bundleId}.dev` : city.bundleId;
  const scheme = isDevelopment ? `${city.slug}-dev` : city.slug;
  const { easProjectId } = city;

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
      infoPlist: {
        NSLocationWhenInUseUsageDescription: locationPurpose,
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
        scheme,
        themeColor: city.themeColor,
      },
      ...(easProjectId && { eas: { projectId: easProjectId } }),
    },
  };
}
