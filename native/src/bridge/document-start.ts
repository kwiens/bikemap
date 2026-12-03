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
// channel the page's commands use, so the two stay in order.

import type { NativeHostInfo } from '@bikemap/platform/native/protocol';

/** Not `bikemap`: the page's own protocol must never mistake this for one of
 *  its messages, nor the bridge host this for a command. */
const DOCUMENT_START_MESSAGE = JSON.stringify({
  source: 'bikemap-app',
  type: 'document-start',
});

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
    window.ReactNativeWebView.postMessage(${JSON.stringify(DOCUMENT_START_MESSAGE)});
  }
})(); true;`;
}

export function isDocumentStart(data: string): boolean {
  return data === DOCUMENT_START_MESSAGE;
}
