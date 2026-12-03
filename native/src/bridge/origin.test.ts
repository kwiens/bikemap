import { describe, expect, it } from 'vitest';
import { isUrlOnAnyOrigin, isUrlOnOrigin, siteOriginsFor } from './origin';

const ORIGIN = 'https://bikechatt.com';

describe('isUrlOnOrigin', () => {
  it.each([
    ['https://bikechatt.com/', true],
    ['https://bikechatt.com/about?x=1#y', true],
    ['https://bikechatt.com.example.net/', false],
    ['https://bikechatt.com:8443/', false],
    ['http://bikechatt.com/', false],
    ['https://evil.example/?next=https://bikechatt.com/', false],
    ['https://bikechatt.com@evil.example/', false],
    ['about:blank', false],
    ['not a url', false],
  ])('%s → %s', (url, expected) => {
    expect(isUrlOnOrigin(url, ORIGIN)).toBe(expected);
  });
});

describe('siteOriginsFor', () => {
  it.each([
    // Production answers on one of the pair and redirects the other.
    [
      'https://www.bikechatt.com',
      ['https://www.bikechatt.com', 'https://bikechatt.com'],
    ],
    [
      'https://ridebend.org/',
      ['https://ridebend.org', 'https://www.ridebend.org'],
    ],
    [
      'https://bikemap-git-branch.vercel.app',
      [
        'https://bikemap-git-branch.vercel.app',
        'https://www.bikemap-git-branch.vercel.app',
      ],
    ],
    // Development hosts have no `www.` twin.
    ['http://192.168.1.20:3000', ['http://192.168.1.20:3000']],
    ['http://localhost:3000', ['http://localhost:3000']],
    ['http://bend.localhost:3000', ['http://bend.localhost:3000']],
    ['http://[::1]:3000', ['http://[::1]:3000']],
  ])('%s → %j', (siteUrl, expected) => {
    expect(siteOriginsFor(siteUrl)).toEqual(expected);
  });

  it('keeps the scheme and port on the twin', () => {
    expect(siteOriginsFor('https://staging.example.com:8443')).toEqual([
      'https://staging.example.com:8443',
      'https://www.staging.example.com:8443',
    ]);
  });

  it('still refuses a lookalike', () => {
    const origins = siteOriginsFor('https://www.bikechatt.com');
    expect(isUrlOnAnyOrigin('https://bikechatt.com/', origins)).toBe(true);
    expect(isUrlOnAnyOrigin('https://www.bikechatt.com/x', origins)).toBe(true);
    expect(isUrlOnAnyOrigin('https://m.bikechatt.com/', origins)).toBe(false);
    expect(isUrlOnAnyOrigin('https://wwwbikechatt.com/', origins)).toBe(false);
    expect(
      isUrlOnAnyOrigin('https://www.bikechatt.com.evil.example/', origins),
    ).toBe(false);
  });
});
