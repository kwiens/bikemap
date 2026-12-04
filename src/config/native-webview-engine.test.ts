import { describe, expect, it } from 'vitest';
import nextDefaultTargets from 'next/dist/shared/lib/modern-browserslist-target';
// JSON, not native/src/webview-engine.ts: compiling the app's TypeScript
// here would load its tsconfig, which extends Expo's, and CI's web job does
// not install the app's dependencies.
import floor from '../../native/src/webview-engine-floor.json';
import packageJson from '../../package.json';

// The Expo app warns riders whose WebView engine is older than the site is
// built for (native/src/webview-engine.ts). Its minimums are a copy of the
// site's browser targets; this keeps the copy from drifting when Next
// changes its default or the site adds a `browserslist` of its own.

/** The site's targets: its own browserslist if it has one, else Next's. */
function siteTargets(): readonly string[] {
  const own = (packageJson as { browserslist?: string | string[] })
    .browserslist;
  if (own === undefined) return nextDefaultTargets;
  return Array.isArray(own) ? own : [own];
}

/** `['chrome 111', 'safari 16.4']`, 'chrome' → '111'. */
function targetVersion(targets: readonly string[], browser: string): string {
  const entry = targets.find((target) =>
    target.toLowerCase().startsWith(`${browser} `),
  );
  if (!entry) {
    throw new Error(
      `No "${browser} <version>" entry in the site's targets (${targets.join(', ')}). ` +
        'Update this test and native/src/webview-engine-floor.json together.',
    );
  }
  return entry.slice(browser.length + 1).trim();
}

describe('native app engine minimums', () => {
  it("match the site's Chrome target", () => {
    expect(String(floor.androidWebViewChrome)).toBe(
      targetVersion(siteTargets(), 'chrome'),
    );
  });

  it("match the site's Safari target (iOS ships Safari at its own version)", () => {
    expect(floor.ios.join('.')).toBe(targetVersion(siteTargets(), 'safari'));
  });
});
