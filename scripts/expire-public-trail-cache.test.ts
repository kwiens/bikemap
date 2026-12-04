import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  expirePublicTrailCache,
  parseSiteUrl,
} from './expire-public-trail-cache';

const CREDENTIALS = { email: 'admin@example.test', password: 'not-a-secret' };

interface StubResponse {
  json?: () => Promise<unknown>;
  ok: boolean;
  status: number;
  url: string;
}

/** Answers each call in turn and records where it went and with what. */
function stubFetch(responses: StubResponse[]) {
  const calls: { authorization: string | null; url: string }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const headers = new Headers(init.headers);
      calls.push({ authorization: headers.get('authorization'), url });
      const response = responses.shift();
      if (!response) throw new Error(`unexpected request to ${url}`);
      return response;
    }),
  );
  return calls;
}

function signedIn(url: string): StubResponse {
  return {
    json: async () => ({ token: 'session-token' }),
    ok: true,
    status: 200,
    url,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('expirePublicTrailCache', () => {
  it('expires the cache and signs out on the origin the sign-in landed on', async () => {
    // The apex redirects to www. fetch drops Authorization on a cross-origin
    // redirect, so the signed-in calls must go to www directly.
    const calls = stubFetch([
      signedIn('https://www.example.test/api/users/login'),
      { ok: true, status: 200, url: '' },
      { ok: true, status: 200, url: '' },
    ]);

    const result = await expirePublicTrailCache(
      'https://example.test',
      CREDENTIALS,
    );

    expect(result).toEqual({
      message: 'Expired the public trail cache at https://www.example.test.',
      ok: true,
    });
    expect(calls).toEqual([
      { authorization: null, url: 'https://example.test/api/users/login' },
      {
        authorization: 'JWT session-token',
        url: 'https://www.example.test/api/trails/expire-public-cache',
      },
      {
        authorization: 'JWT session-token',
        url: 'https://www.example.test/api/users/logout',
      },
    ]);
  });

  it('stops when the sign-in is refused', async () => {
    const calls = stubFetch([
      {
        ok: false,
        status: 401,
        url: 'https://www.example.test/api/users/login',
      },
    ]);

    const result = await expirePublicTrailCache(
      'https://www.example.test',
      CREDENTIALS,
    );

    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/refused the admin sign-in \(HTTP 401\)/);
    expect(calls).toHaveLength(1);
  });

  it('still signs out when expiring the cache is refused', async () => {
    const calls = stubFetch([
      signedIn('https://www.example.test/api/users/login'),
      { ok: false, status: 401, url: '' },
      { ok: true, status: 200, url: '' },
    ]);

    const result = await expirePublicTrailCache(
      'https://www.example.test',
      CREDENTIALS,
    );

    expect(result.ok).toBe(false);
    expect(calls.at(-1)?.url).toBe('https://www.example.test/api/users/logout');
  });
});

describe('parseSiteUrl', () => {
  it('keeps only the origin and rejects non-http URLs', () => {
    expect(parseSiteUrl(['--site-url=https://www.example.test/admin'])).toBe(
      'https://www.example.test',
    );
    expect(parseSiteUrl([])).toBeNull();
    expect(() => parseSiteUrl(['--site-url=ftp://example.test'])).toThrow(
      /http\(s\)/,
    );
  });
});
