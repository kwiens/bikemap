// How the app learns that the WebView holds a new document, so it can release
// what the previous one was holding (its GPS watch, the screen hold).
//
// `onLoadStart` cannot be that signal. On Android react-native-webview also
// fires it from `doUpdateVisitedHistory`, which is every `history.pushState`
// and `replaceState` — and the page rewrites its URL whenever a rider selects
// a trail. On iOS a same-document hash navigation fires it too. Treating
// either as a reload would cut the GPS watch out from under a live recording.
//
// Instead a script injected into every document says so once, over the same
// channel the page's commands use, so the two stay in order. It also reports
// the WebView's user agent, which is where Android's engine version is
// (webview-engine.ts); it runs before the page's own scripts, so it reports
// even when the engine is too old for them to run at all.

import type { NativeHostInfo } from '@bikemap/platform/native/protocol';

/** Not `bikemap`: the page's own protocol must never mistake this for one of
 *  its messages, nor the bridge host this for a command. */
const MESSAGE_SOURCE = 'bikemap-app';
const MESSAGE_TYPE = 'document-start';

/** What a new document reports about itself. */
export interface DocumentStart {
  /** The WebView's `navigator.userAgent`; empty if it had none. */
  userAgent: string;
}

/**
 * The script for `injectedJavaScriptBeforeContentLoaded`.
 *
 * The flag lives on `window`, so a platform that runs the script again in
 * the same document (Android does, on some same-document navigations) stays
 * silent, while a genuinely new document starts with a clean `window` and
 * announces itself.
 *
 * It also sets the host info as the `__bikemapNative` global the page falls
 * back to. `injectedJavaScriptObject` is the primary route, but on Android
 * react-native-webview installs it from this same injection pass rather than
 * natively, so the fallback costs nothing. The page later adds its `receive`
 * function to that object; existing members are kept in case this ever runs
 * after the page has.
 */
export function documentStartScript(hostInfo: NativeHostInfo): string {
  return `(function () {
  if (window.__bikemapAppDocumentAnnounced) return;
  window.__bikemapAppDocumentAnnounced = true;
  window.__bikemapNative = Object.assign(${JSON.stringify(hostInfo)}, window.__bikemapNative);
  if (window.ReactNativeWebView) {
    window.ReactNativeWebView.postMessage(JSON.stringify({
      source: ${JSON.stringify(MESSAGE_SOURCE)},
      type: ${JSON.stringify(MESSAGE_TYPE)},
      userAgent: (window.navigator && window.navigator.userAgent) || ''
    }));
  }
})(); true;`;
}

/** The document-start announcement, or null for any other message. */
export function readDocumentStart(data: string): DocumentStart | null {
  // Cheap test first: every bridge command passes through here.
  if (!data.includes(MESSAGE_TYPE)) return null;
  let message: unknown;
  try {
    message = JSON.parse(data);
  } catch {
    return null;
  }
  if (typeof message !== 'object' || message === null) return null;
  const { source, type, userAgent } = message as Record<string, unknown>;
  if (source !== MESSAGE_SOURCE || type !== MESSAGE_TYPE) return null;
  return { userAgent: typeof userAgent === 'string' ? userAgent : '' };
}
