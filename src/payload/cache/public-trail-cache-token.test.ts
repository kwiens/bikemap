import { describe, expect, it } from 'vitest';
import {
  isValidPublicTrailCacheToken,
  publicTrailCacheToken,
  TOKEN_LIFETIME_MS,
} from './public-trail-cache-token';

const SECRET = 'deployment-secret';
const NOW_MS = Date.UTC(2026, 11, 3, 18, 30);

describe('public trail cache token', () => {
  it('accepts a token signed with the same secret', () => {
    const token = publicTrailCacheToken(SECRET, NOW_MS);

    expect(isValidPublicTrailCacheToken(token, SECRET, NOW_MS)).toBe(true);
  });

  it('rejects a token signed with another secret', () => {
    const token = publicTrailCacheToken('another-deployment', NOW_MS);

    expect(isValidPublicTrailCacheToken(token, SECRET, NOW_MS)).toBe(false);
  });

  it('rejects a token outside its lifetime in either direction', () => {
    const token = publicTrailCacheToken(SECRET, NOW_MS);
    const late = NOW_MS + TOKEN_LIFETIME_MS + 1000;
    const early = NOW_MS - TOKEN_LIFETIME_MS - 1000;

    expect(isValidPublicTrailCacheToken(token, SECRET, late)).toBe(false);
    expect(isValidPublicTrailCacheToken(token, SECRET, early)).toBe(false);
  });

  it('rejects a token whose issue time was changed', () => {
    const [issuedAt, signature] = publicTrailCacheToken(SECRET, NOW_MS).split(
      '.',
    );
    const forged = `${Number(issuedAt) + 1}.${signature}`;

    expect(isValidPublicTrailCacheToken(forged, SECRET, NOW_MS)).toBe(false);
  });

  it('rejects malformed tokens and an empty secret', () => {
    const token = publicTrailCacheToken(SECRET, NOW_MS);

    expect(isValidPublicTrailCacheToken('', SECRET, NOW_MS)).toBe(false);
    expect(isValidPublicTrailCacheToken('123.abc', SECRET, NOW_MS)).toBe(false);
    expect(isValidPublicTrailCacheToken(token, '', NOW_MS)).toBe(false);
  });
});
