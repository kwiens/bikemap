import { describe, expect, it } from 'vitest';
import {
  MIN_ANDROID_WEBVIEW_CHROME,
  checkWebViewEngine,
  chromeMajorVersion,
  playStoreUrls,
} from './webview-engine';

// Real user agents: an Android System WebView carries `; wv` and a Chrome
// token; WKWebView carries neither.
const ANDROID_WEBVIEW = (chrome: number) =>
  `Mozilla/5.0 (Linux; Android 10; K; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/${chrome}.0.6099.230 Mobile Safari/537.36 BikemapApp/1.0.0 (android; chattanooga)`;
const IOS_WKWEBVIEW =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 16_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 BikemapApp/1.0.0 (ios; chattanooga)';

describe('chromeMajorVersion', () => {
  it('reads the major version of the Chrome token', () => {
    expect(chromeMajorVersion(ANDROID_WEBVIEW(120))).toBe(120);
  });

  it('is null without one', () => {
    expect(chromeMajorVersion(IOS_WKWEBVIEW)).toBeNull();
    expect(chromeMajorVersion('')).toBeNull();
  });
});

describe('checkWebViewEngine', () => {
  it('accepts an Android WebView at or above the site target', () => {
    expect(
      checkWebViewEngine({
        os: 'android',
        osVersion: 29,
        userAgent: ANDROID_WEBVIEW(MIN_ANDROID_WEBVIEW_CHROME),
      }),
    ).toEqual({ isSupported: true });
  });

  it('flags an Android WebView below it, whatever the Android version', () => {
    expect(
      checkWebViewEngine({
        os: 'android',
        osVersion: 34,
        userAgent: ANDROID_WEBVIEW(95),
      }),
    ).toEqual({
      isSupported: false,
      component: 'android-webview',
      current: '95',
      required: '111',
    });
  });

  it.each([24, 26, 28])(
    'sends Android API %i to Chrome, which provides its WebView',
    (api) => {
      expect(
        checkWebViewEngine({
          os: 'android',
          osVersion: api,
          userAgent: ANDROID_WEBVIEW(90),
        }),
      ).toMatchObject({ isSupported: false, component: 'android-chrome' });
    },
  );

  it('sends Android 10 (API 29) and later to Android System WebView', () => {
    expect(
      checkWebViewEngine({
        os: 'android',
        osVersion: 29,
        userAgent: ANDROID_WEBVIEW(90),
      }),
    ).toMatchObject({ component: 'android-webview' });
  });

  it('decides iOS by the OS version, not the user agent', () => {
    expect(
      checkWebViewEngine({ os: 'ios', osVersion: '16.3.1', userAgent: '' }),
    ).toEqual({
      isSupported: false,
      component: 'ios',
      current: '16.3',
      required: '16.4',
    });
    expect(
      checkWebViewEngine({ os: 'ios', osVersion: '16.4', userAgent: '' }),
    ).toEqual({ isSupported: true });
    expect(
      checkWebViewEngine({ os: 'ios', osVersion: '17', userAgent: '' }),
    ).toEqual({ isSupported: true });
    expect(
      checkWebViewEngine({ os: 'ios', osVersion: '15.8', userAgent: '' }),
    ).toMatchObject({ isSupported: false, current: '15.8' });
  });

  it('never blocks on what it cannot read', () => {
    expect(
      checkWebViewEngine({ os: 'android', osVersion: 29, userAgent: 'odd' }),
    ).toEqual({ isSupported: true });
    expect(
      checkWebViewEngine({ os: 'ios', osVersion: 'unknown', userAgent: '' }),
    ).toEqual({ isSupported: true });
    expect(
      checkWebViewEngine({ os: 'web', osVersion: '', userAgent: '' }),
    ).toEqual({ isSupported: true });
  });
});

describe('playStoreUrls', () => {
  it('opens the package the rider has to update', () => {
    expect(playStoreUrls('android-chrome')).toEqual([
      'market://details?id=com.android.chrome',
      'https://play.google.com/store/apps/details?id=com.android.chrome',
    ]);
    expect(playStoreUrls('android-webview')[0]).toBe(
      'market://details?id=com.google.android.webview',
    );
  });
});
