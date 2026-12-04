// How the page learns where the system bars are once it is drawn under them.
//
// The WebView fills the screen on both platforms, under the status bar, the
// notch and the navigation bar or home indicator. The page keeps its
// controls clear of them with `env(safe-area-inset-*)`, which WKWebView
// always reports. Android WebView reports them only from WebView 136 (and
// for a WebView that is not fullscreen only from 144); an older WebView
// reports zero, and Play updates WebView on its own schedule. So on Android
// the app also hands the page the insets it measured, as CSS custom
// properties on <html>, and the site takes the larger of the two
// (`--safe-*` in globals.css). Where WebView does report them the two agree,
// so nothing is counted twice.
//
// The `data-edge-to-edge` attribute is what tells the site's CSS that it is
// under the bars at all. Only the app sets it, so a browser or an installed
// PWA lays out exactly as before. Contract: docs/guides/native-shell.md
// "Safe areas".

export interface SafeAreaInsets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

const SIDES = ['top', 'right', 'bottom', 'left'] as const;

/**
 * A script that marks the document as drawn edge to edge and, given insets,
 * sets them as `--native-safe-area-inset-<side>` in CSS pixels (which are
 * React Native's density-independent pixels: the WebView runs at
 * `textZoom={100}` and the page's viewport is `width=device-width`).
 *
 * Safe to run any number of times in one document; each run replaces the
 * values. At document start <html> may not exist yet, so the script waits
 * for it instead of dropping the values.
 */
export function safeAreaScript(insets: SafeAreaInsets | null): string {
  const values = insets ? cssValues(insets) : null;
  return `(function (values) {
  function apply() {
    var root = document.documentElement;
    if (!root) return false;
    root.setAttribute('data-edge-to-edge', '');
    if (values) {
      for (var name in values) root.style.setProperty(name, values[name]);
    }
    return true;
  }
  if (apply()) return;
  var observer = new MutationObserver(function () {
    if (apply()) observer.disconnect();
  });
  observer.observe(document, { childList: true });
})(${JSON.stringify(values)}); true;`;
}

/** Whole or half pixels: insets come in dp and some devices report
 *  fractions, which would only churn the injected values. */
function cssValues(insets: SafeAreaInsets): Record<string, string> {
  const values: Record<string, string> = {};
  for (const side of SIDES) {
    const raw = insets[side];
    const px = Number.isFinite(raw) && raw > 0 ? Math.round(raw * 2) / 2 : 0;
    values[`--native-safe-area-inset-${side}`] = `${px}px`;
  }
  return values;
}
