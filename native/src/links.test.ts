import { describe, expect, it } from 'vitest';
import { siteUrlForLink } from './links';

const ORIGIN = 'https://www.bikechatt.com';
const TARGET = {
  origins: [ORIGIN, 'https://bikechatt.com'],
  scheme: 'bikechatt',
};

describe('siteUrlForLink', () => {
  it.each([
    // The app's own scheme carries a path on the site.
    ['bikechatt://', 'https://www.bikechatt.com/'],
    ['bikechatt://about', 'https://www.bikechatt.com/about'],
    [
      'bikechatt://trail/raccoon-mountain?tab=mtb#top',
      'https://www.bikechatt.com/trail/raccoon-mountain?tab=mtb#top',
    ],
    ['bikechatt:///about', 'https://www.bikechatt.com/about'],
    ['BikeChatt://about', 'https://www.bikechatt.com/about'],
    // Links to the site itself pass through untouched, on either of its
    // origins (the site redirects one to the other).
    [
      'https://www.bikechatt.com/about?x=1',
      'https://www.bikechatt.com/about?x=1',
    ],
    ['https://bikechatt.com/about?x=1', 'https://bikechatt.com/about?x=1'],
  ])('%s → %s', (link, expected) => {
    expect(siteUrlForLink(link, TARGET)).toBe(expected);
  });

  it.each([
    // Another site, however it is dressed up.
    'https://evil.example/',
    'https://bikechatt.com.evil.example/',
    'http://bikechatt.com/',
    // Another app's scheme.
    'ridebend://about',
    // The development build's launcher, in each form it has taken.
    'exp+bikechatt://expo-development-client/?url=http%3A%2F%2F10.0.0.2%3A8081',
    'bikechatt://expo-development-client/?url=http%3A%2F%2F10.0.0.2%3A8081',
    'bikechatt://?__expo_url=http%3A%2F%2F10.0.0.2%3A8081',
    'bikechatt://about?__expo_disable_fab=1',
    'javascript:alert(1)',
    'not a link',
    '',
  ])('ignores %s', (link) => {
    expect(siteUrlForLink(link, TARGET)).toBeNull();
  });

  it('cannot be pointed at another host through the app scheme', () => {
    for (const link of [
      'bikechatt:////evil.example/x',
      'bikechatt://\\\\evil.example/x',
      'bikechatt://%2F%2Fevil.example/x',
      'bikechatt://x@evil.example/',
    ]) {
      const page = siteUrlForLink(link, TARGET);
      if (page !== null) {
        expect(new URL(page).origin).toBe(ORIGIN);
      }
    }
  });
});
