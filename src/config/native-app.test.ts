import { describe, expect, it } from 'vitest';
import { CITIES } from '../../native/cities';
import { siteConfigs } from './site.config';

// The Expo app (native/) keeps its own list of cities, because its build
// config cannot import the web app's. This keeps the two from drifting:
// a city added to the site without an app, or renamed or recoloured on one
// side only, fails here.

/** The site's host without `www.`: production serves one and redirects the
 *  other, and the app trusts both. */
function bareHost(url: string): string {
  return new URL(url).hostname.replace(/^www\./, '');
}

describe('native app cities', () => {
  it('covers every city the site serves', () => {
    expect(Object.keys(CITIES).sort()).toEqual(Object.keys(siteConfigs).sort());
  });

  it.each(Object.entries(CITIES))('%s matches the site config', (id, city) => {
    const site = siteConfigs[id as keyof typeof siteConfigs];
    expect(city.name).toBe(site.name);
    expect(city.themeColor.toLowerCase()).toBe(site.themeColor.toLowerCase());
    expect(bareHost(city.url)).toBe(bareHost(site.url));
    expect(new URL(city.url).protocol).toBe('https:');
  });
});
