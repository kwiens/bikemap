// Verified app links: a link to the site opens the city's app when it is
// installed. Each platform checks a file the site serves against the app's
// identity, which lives with the rest of the app's per-city data in
// native/cities.json. Until a city has the identity a platform needs (the
// Apple team id, the Android signing fingerprints) the site serves nothing
// and the app claims nothing, so links keep opening the browser.

// Types only from native/cities.ts, data straight from the JSON: loading the
// .ts module would make the bundler read native/tsconfig.json, which extends
// a config from the app's own packages, absent where only the site installs.
import type { City, CityId } from '../../native/cities';
import cities from '../../native/cities.json';

const CITIES: Record<CityId, City> = cities;

/**
 * The only path the app claims: shared trail and route links are the home
 * page with `?trail=` or `?route=`. Everything else (the admin, the embed,
 * About, the API) stays in the browser.
 */
export const APP_LINK_PATH = '/';

interface AppleAppSiteAssociation {
  applinks: {
    details: Array<{
      appIDs: string[];
      components: Array<{ '/': string; exclude?: boolean }>;
    }>;
  };
}

interface AssetLink {
  relation: string[];
  target: {
    namespace: 'android_app';
    package_name: string;
    sha256_cert_fingerprints: string[];
  };
}

const SHA256_FINGERPRINT = /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/;

export function cityAppLinks(cityId: CityId): City {
  return CITIES[cityId];
}

/** The site's apple-app-site-association, or null when the city's iOS app
 *  cannot claim links yet. */
export function appleAppSiteAssociation(
  city: City,
): AppleAppSiteAssociation | null {
  if (!city.appleTeamId) return null;
  return {
    applinks: {
      details: [
        {
          appIDs: [`${city.appleTeamId}.${city.bundleId}`],
          components: [{ '/': APP_LINK_PATH }],
        },
      ],
    },
  };
}

/** The site's assetlinks.json, or null when the city's Android app cannot
 *  claim links yet. Fingerprints are checked here because a malformed one
 *  makes Android reject the whole file without saying why. */
export function assetLinks(city: City): AssetLink[] | null {
  const fingerprints = (city.androidCertSha256 ?? []).map((value) =>
    value.trim().toUpperCase(),
  );
  if (fingerprints.length === 0) return null;
  const malformed = fingerprints.filter(
    (value) => !SHA256_FINGERPRINT.test(value),
  );
  if (malformed.length > 0) {
    throw new Error(
      `Malformed Android signing fingerprint for ${city.bundleId}: ${malformed.join(', ')}`,
    );
  }
  return [
    {
      relation: ['delegate_permission/common.handle_all_urls'],
      target: {
        namespace: 'android_app',
        package_name: city.bundleId,
        sha256_cert_fingerprints: fingerprints,
      },
    },
  ];
}
