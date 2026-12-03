// The cities the app is built for: one store app each, keyed by the web
// app's city id. The data is cities.json, because app.config.ts is loaded by
// Expo's config reader, which can require JSON but not another TypeScript
// module. This file gives it types for the app's own code and for the web
// app's test that keeps it in step with `siteConfigs`
// (src/config/native-app.test.ts): adding a city to the site without adding
// it here fails that test.

import cities from './cities.json';

export type CityId = keyof typeof cities;

export interface City {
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

export const CITIES: Record<CityId, City> = cities;
