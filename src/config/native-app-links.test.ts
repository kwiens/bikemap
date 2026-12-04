import { describe, expect, it } from 'vitest';
import type { City } from '../../native/cities';
import { appleAppSiteAssociation, assetLinks } from './native-app-links';

const FINGERPRINT = Array.from({ length: 32 }, (_, i) =>
  i.toString(16).padStart(2, '0'),
)
  .join(':')
  .toUpperCase();

function city(overrides: Partial<City> = {}): City {
  return {
    name: 'Bike Chatt',
    slug: 'bikechatt',
    url: 'https://www.bikechatt.com',
    bundleId: 'com.bikechatt.app',
    themeColor: '#c3f44d',
    ...overrides,
  };
}

describe('appleAppSiteAssociation', () => {
  it('serves nothing until the city has an Apple team', () => {
    expect(appleAppSiteAssociation(city())).toBeNull();
  });

  it('claims only the home page, where shared trail and route links point', () => {
    expect(
      appleAppSiteAssociation(city({ appleTeamId: 'ABCDE12345' })),
    ).toEqual({
      applinks: {
        details: [
          {
            appIDs: ['ABCDE12345.com.bikechatt.app'],
            components: [{ '/': '/' }],
          },
        ],
      },
    });
  });
});

describe('assetLinks', () => {
  it('serves nothing until the city has a signing fingerprint', () => {
    expect(assetLinks(city())).toBeNull();
    expect(assetLinks(city({ androidCertSha256: [] }))).toBeNull();
  });

  it('names the package and its fingerprints, normalised to upper case', () => {
    expect(
      assetLinks(
        city({ androidCertSha256: [` ${FINGERPRINT.toLowerCase()} `] }),
      ),
    ).toEqual([
      {
        relation: ['delegate_permission/common.handle_all_urls'],
        target: {
          namespace: 'android_app',
          package_name: 'com.bikechatt.app',
          sha256_cert_fingerprints: [FINGERPRINT],
        },
      },
    ]);
  });

  it('refuses a malformed fingerprint rather than serve a file Android rejects', () => {
    expect(() => assetLinks(city({ androidCertSha256: ['AB:CD'] }))).toThrow(
      /Malformed Android signing fingerprint/,
    );
  });
});
