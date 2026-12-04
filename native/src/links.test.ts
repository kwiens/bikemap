import { describe, expect, it } from 'vitest';
import {
  LAUNCH_ACTIONS,
  isLaunchAction,
} from '@bikemap/platform/native/protocol';
import { SHORTCUTS, incomingLink, shortcutLink, siteUrlForLink } from './links';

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
    // expo-sharing's share intent: a file to collect, not a page.
    'bikechatt://expo-sharing',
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

describe('home-screen shortcuts', () => {
  it('has a shortcut for every launch action the page knows, and no other', () => {
    // shortcuts.json is read as plain JSON: nothing else checks its actions.
    expect(SHORTCUTS.map((shortcut) => shortcut.action)).toEqual([
      ...LAUNCH_ACTIONS,
    ]);
  });

  it.each(SHORTCUTS.map((shortcut) => shortcut.action))(
    '%s opens the map with its action, in either build',
    (action) => {
      expect(siteUrlForLink(shortcutLink('bikechatt', action), TARGET)).toBe(
        `https://www.bikechatt.com/?action=${action}`,
      );
      // The development build has its own scheme.
      expect(
        siteUrlForLink(shortcutLink('bikechatt-dev', action), {
          ...TARGET,
          scheme: 'bikechatt-dev',
        }),
      ).toBe(`https://www.bikechatt.com/?action=${action}`);
    },
  );

  it('knows only its own actions', () => {
    expect(isLaunchAction('record')).toBe(true);
    expect(isLaunchAction('trails-near-me')).toBe(true);
    expect(isLaunchAction('delete')).toBe(false);
    expect(isLaunchAction(null)).toBe(false);
  });
});

describe('incomingLink', () => {
  const android = { ...TARGET, platform: 'android' as const };
  const ios = { ...TARGET, platform: 'ios' as const };

  it('opens pages, including shortcuts', () => {
    expect(incomingLink('bikechatt:///?action=record', android)).toEqual({
      kind: 'page',
      url: 'https://www.bikechatt.com/?action=record',
    });
    expect(incomingLink('https://www.bikechatt.com/about', ios)).toEqual({
      kind: 'page',
      url: 'https://www.bikechatt.com/about',
    });
  });

  it('imports a content URI on Android only', () => {
    const uri =
      'content://com.android.providers.downloads.documents/document/42';
    expect(incomingLink(uri, android)).toEqual({ kind: 'file', uri });
    expect(incomingLink(uri, ios)).toBeNull();
  });

  it('imports only iOS inbox copies as file URLs', () => {
    const inbox =
      'file:///private/var/mobile/Containers/Data/Application/ABC/Documents/Inbox/Loop%20(1).gpx';
    expect(incomingLink(inbox, ios)).toEqual({ kind: 'file', uri: inbox });
    expect(incomingLink(inbox, android)).toBeNull();
    for (const elsewhere of [
      'file:///private/var/mobile/Containers/Data/Application/ABC/Documents/rides/index.json',
      'file:///private/var/mobile/Containers/Data/Application/ABC/Documents/Inbox/../rides/index.json',
      'file:///private/var/mobile/Containers/Data/Application/ABC/Documents/Inbox/%2E%2E/rides/x',
      'file:///etc/passwd',
    ]) {
      expect(incomingLink(elsewhere, ios)).toBeNull();
    }
  });

  it("collects an Android share from expo-sharing's link", () => {
    expect(incomingLink('bikechatt://expo-sharing', android)).toEqual({
      kind: 'share',
    });
    expect(incomingLink('bikechatt://expo-sharing', ios)).toBeNull();
    expect(incomingLink('ridebend://expo-sharing', android)).toBeNull();
  });

  it('ignores anything else', () => {
    for (const link of ['javascript:alert(1)', 'https://evil.example/', '']) {
      expect(incomingLink(link, android)).toBeNull();
    }
  });
});
