import * as Linking from 'expo-linking';
import * as SplashScreen from 'expo-splash-screen';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  BackHandler,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  WebView,
  type WebViewMessageEvent,
  type WebViewNavigation,
} from 'react-native-webview';
import type {
  ShouldStartLoadRequest,
  WebViewErrorEvent,
  WebViewHttpErrorEvent,
} from 'react-native-webview/lib/WebViewTypes';
import { expoBackgroundLocation } from './adapters/background-location';
import { expoHeading } from './adapters/heading';
import {
  discardInboxCopy,
  expoFileSource,
  takeSharedFileUris,
} from './adapters/incoming-files';
import { rideJournal } from './adapters/journal-files';
import { lockScreen } from './adapters/lock-screen';
import { expoKeepAwake } from './adapters/keep-awake';
import { expoLocation } from './adapters/location';
import { rideStore } from './adapters/ride-files';
import { expoShare } from './adapters/share';
import { onShortcut, takeShortcutLink } from './adapters/shortcuts';
import {
  documentStartScript,
  readDocumentStart,
} from './bridge/document-start';
import { HOST_INFO, createBridgeHost, type BridgeHost } from './bridge/host';
import { readIncomingFile } from './import/incoming-file';
import { isCancelledLoad, isOfflineError } from './network-errors';
import { appVariant, appVersion } from './runtime';
import { incomingLinkFor, isSiteUrl, site } from './site';
import {
  playStoreUrls,
  type AndroidEngineComponent,
  checkWebViewEngine,
  type EngineCheck,
} from './webview-engine';

// How the page learns it is inside the app and what the app provides
// (docs/guides/native-shell.md §1). An injected object rather than an early
// script: on Android a script injected before content can lose the race with
// the page's own.
const INJECTED_OBJECT = { bikemap: HOST_INFO };
const DOCUMENT_START_SCRIPT = documentStartScript(HOST_INFO);

/**
 * Schemes handed to the OS when the page links to them. Anything else that
 * is not our own site (`javascript:`, `data:`, `file:`, an app's private
 * scheme) is simply not followed.
 */
const EXTERNAL_SCHEMES = ['http:', 'https:', 'mailto:', 'tel:', 'sms:', 'geo:'];

function schemeOf(url: string): string {
  const colon = url.indexOf(':');
  return colon === -1 ? '' : url.slice(0, colon + 1).toLowerCase();
}

/** What opened the app: an iOS quick action (which is not a link to the
 *  OS) or a link, if either. */
function launchLink(): string | null {
  return takeShortcutLink() ?? Linking.getLinkingURL();
}

/** The page to start on: the page the launch link names, otherwise the
 *  site's home page (also for a file, which the page is handed once it has
 *  loaded). */
function initialPageUrl(link: string | null): string {
  const incoming = link ? incomingLinkFor(link) : null;
  return incoming?.kind === 'page' ? incoming.url : site.url;
}

/** The splash screen is held until the first page is up, but never longer
 *  than this: a page that hangs must not look like a frozen app. */
const SPLASH_TIMEOUT_MS = 8000;

/**
 * The loading cover goes once the page has loaded, or after this long
 * regardless: a load that never reports finishing (a stalled subresource on
 * a weak signal) must not leave the spinner over a page that works. The
 * iFixit app learned the same and uses 10 s.
 */
const LOADING_COVER_TIMEOUT_MS = 15_000;

type Failure = 'offline' | 'error';

// react-native-webview declares `WebView<P = undefined>` with props
// `WebViewProps & P`, which TypeScript reduces to `never` for the default.
// Naming an empty extension restores the real props.
type SiteWebView = WebView<object>;

/**
 * The public map in a WebView, with the app answering its bridge commands:
 * GPS, keep-awake, the compass and the share sheet.
 *
 * On iOS the WebView is drawn edge to edge, under the status bar and the home
 * indicator. The page declares `viewport-fit=cover` and pads its controls
 * with `env(safe-area-inset-*)`, which WKWebView reports, so they clear the
 * notch while the map fills the screen. Android stays inset by the safe
 * areas: its WebViews report those insets inconsistently edge to edge, so
 * going full-bleed there needs device testing first.
 */
export function MapShell() {
  const safeAreaInsets = useSafeAreaInsets();
  const insets = Platform.OS === 'ios' ? NO_INSETS : safeAreaInsets;
  const webViewRef = useRef<SiteWebView>(null);
  // Created and disposed by the effect below, so a remount (Fast Refresh,
  // Strict Mode) gets a fresh host instead of a disposed one that would
  // silently ignore every message.
  const hostRef = useRef<BridgeHost | null>(null);
  const canGoBackRef = useRef(false);

  // Read once: a quick action is taken from the module when read. Where a
  // (re)mounted WebView starts comes from it; later links navigate the live
  // page instead of changing this: both platforms ignore a `source` equal to
  // the one they already have, so the same link twice would do nothing.
  const [launch] = useState(() => {
    const link = launchLink();
    return { link, startUrl: initialPageUrl(link) };
  });
  const startUrl = launch.startUrl;
  // A file the app was launched with is imported once, however often the
  // effect below runs.
  const isLaunchLinkHandledRef = useRef(false);
  // Bumped to throw the WebView away and mount a new one: the only recovery
  // from a dead web process on Android, and a clean one on iOS.
  const [webViewGeneration, setWebViewGeneration] = useState(0);
  const [isWebProcessDead, setIsWebProcessDead] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [failure, setFailure] = useState<Failure | null>(null);
  // A WebView engine older than the site supports (webview-engine.ts). The
  // engine cannot change while the app runs, so it is checked once.
  const [staleEngine, setStaleEngine] = useState<StaleEngine | null>(null);
  const hasCheckedEngineRef = useRef(false);

  useEffect(() => {
    const host = createBridgeHost({
      location: expoLocation,
      keepAwake: expoKeepAwake,
      heading: expoHeading,
      share: expoShare,
      recording: {
        journal: rideJournal,
        location: expoBackgroundLocation,
        lockScreen,
      },
      rides: rideStore,
      deliver: (json) => {
        // `receive` exists once the page has used a device service. The
        // event is passed as a string literal, never spliced in as code.
        webViewRef.current?.injectJavaScript(
          `(function (h) { if (h && h.receive) h.receive(${JSON.stringify(json)}); })(window.__bikemapNative); true;`,
        );
      },
      log: (message, detail) => console.warn(`[bridge] ${message}`, detail),
    });
    hostRef.current = host;
    // Stored ride fixes stream to the page only while it can run.
    host.appStateChanged(AppState.currentState === 'active');
    const appState = AppState.addEventListener('change', (state) => {
      host.appStateChanged(state === 'active');
    });
    return () => {
      appState.remove();
      host.dispose();
      if (hostRef.current === host) hostRef.current = null;
    };
  }, []);

  // Never leave the splash screen up for a page that will not finish.
  useEffect(() => {
    const timer = setTimeout(hideSplash, SPLASH_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (!isLoading) return;
    const timer = setTimeout(
      () => setIsLoading(false),
      LOADING_COVER_TIMEOUT_MS,
    );
    return () => clearTimeout(timer);
  }, [isLoading]);

  // Links the OS hands us while running (the app's own scheme, the site's
  // https links once universal links are configured, Android's shortcuts)
  // open as pages of the site; files opened with or shared to the app go to
  // the host, which hands them to the page. The launch link's page is
  // `initialPageUrl`'s; a file it carried is read here once.
  useEffect(() => {
    const importFile = async (uri: string) => {
      const pending = await readIncomingFile(uri, expoFileSource);
      discardInboxCopy(uri);
      hostRef.current?.fileReceived(pending);
    };
    const handleLink = (link: string, isLaunch: boolean) => {
      const incoming = incomingLinkFor(link);
      if (!incoming) return;
      if (incoming.kind === 'file') {
        void importFile(incoming.uri);
      } else if (incoming.kind === 'share') {
        for (const uri of takeSharedFileUris()) void importFile(uri);
      } else if (!isLaunch) {
        webViewRef.current?.injectJavaScript(
          `window.location.href = ${JSON.stringify(incoming.url)}; true;`,
        );
      }
    };

    if (!isLaunchLinkHandledRef.current) {
      isLaunchLinkHandledRef.current = true;
      if (launch.link) handleLink(launch.link, true);
    }

    const linkSubscription = Linking.addEventListener('url', ({ url }) =>
      handleLink(url, false),
    );
    // An iOS quick action chosen while the app runs.
    const stopShortcuts = onShortcut(() => {
      const shortcut = takeShortcutLink();
      if (shortcut) handleLink(shortcut, false);
    });
    return () => {
      linkSubscription.remove();
      stopShortcuts();
    };
  }, [launch.link]);

  // The OS kills a backgrounded WebView's process when memory is short, which
  // leaves a blank view. Replace it once the rider can see the app again; a
  // process started in the background would only be killed again.
  useEffect(() => {
    if (!isWebProcessDead) return;
    const restart = () => {
      // The new WebView starts with no history to go back through.
      canGoBackRef.current = false;
      setIsWebProcessDead(false);
      setFailure(null);
      setIsLoading(true);
      setWebViewGeneration((generation) => generation + 1);
    };
    if (AppState.currentState === 'active') {
      restart();
      return;
    }
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') restart();
    });
    return () => subscription.remove();
  }, [isWebProcessDead]);

  // Android's back button walks the page's history before leaving the app.
  useEffect(() => {
    const subscription = BackHandler.addEventListener(
      'hardwareBackPress',
      () => {
        if (!canGoBackRef.current) return false;
        webViewRef.current?.goBack();
        return true;
      },
    );
    return () => subscription.remove();
  }, []);

  const handleWebProcessGone = useCallback(() => {
    // The page that owned the GPS watch and the screen hold is gone.
    hostRef.current?.pageReloaded();
    setIsWebProcessDead(true);
  }, []);

  // Only our own site navigates inside the app; everything else (partner
  // links on the About page, Mapbox attribution, mailto:) goes to the OS.
  // Compared by parsed origin: a prefix test would also admit
  // `https://bikechatt.com.example.net`, and with it the bridge.
  const handleShouldStartLoad = useCallback(
    (request: ShouldStartLoadRequest) => {
      // iOS asks about frames too; an embedded frame is not a navigation.
      if (request.isTopFrame === false) return true;
      if (isSiteUrl(request.url)) return true;
      if (request.url.startsWith('about:')) return true;
      if (EXTERNAL_SCHEMES.includes(schemeOf(request.url))) {
        void Linking.openURL(request.url).catch(() => {});
      }
      return false;
    },
    [],
  );

  const handleMessage = useCallback((event: WebViewMessageEvent) => {
    const { data, url } = event.nativeEvent;
    // A new document, whatever it is: the previous page's GPS watch and
    // screen hold have no owner any more. (Not `onLoadStart`, which also
    // fires for history changes inside one document; see document-start.ts.)
    const documentStart = readDocumentStart(data);
    if (documentStart) {
      hostRef.current?.pageReloaded();
      if (!hasCheckedEngineRef.current) {
        hasCheckedEngineRef.current = true;
        const check = checkWebViewEngine({
          os: Platform.OS,
          osVersion: Platform.Version,
          userAgent: documentStart.userAgent,
        });
        if (!check.isSupported) {
          console.warn('[webview] engine older than the site supports', check);
          setStaleEngine(check);
        }
      }
      return;
    }
    // Commands are accepted only from our own pages: the bridge hands out
    // location, so a page that slipped past the navigation check (a
    // redirect) must not be able to drive it.
    if (!isSiteUrl(url)) return;
    hostRef.current?.handleMessage(data);
  }, []);

  const handleNavigationStateChange = useCallback(
    (navigation: WebViewNavigation) => {
      canGoBackRef.current = navigation.canGoBack;
      // Android allows a navigation the app did not answer in time
      // (react-native-webview waits 250 ms for onShouldStartLoadWithRequest),
      // so another site can end up loaded here. Its commands are refused,
      // but it must not inherit a GPS watch either: a page that defines
      // `__bikemapNative.receive` would be handed the rider's positions.
      const scheme = schemeOf(navigation.url);
      const isWebPage = scheme === 'http:' || scheme === 'https:';
      if (isWebPage && !isSiteUrl(navigation.url)) {
        hostRef.current?.pageReloaded();
      }
    },
    [],
  );

  const handleLoadEnd = useCallback(() => {
    setIsLoading(false);
    hideSplash();
  }, []);

  const handleError = useCallback((event: WebViewErrorEvent) => {
    const { code, domain } = event.nativeEvent;
    if (isCancelledLoad(Platform.OS, code)) return;
    // Android replaces the page with its error page, which never announces
    // itself; on iOS a failed navigation leaves the previous page running.
    if (Platform.OS === 'android') hostRef.current?.pageReloaded();
    setFailure(isOfflineError(Platform.OS, code, domain) ? 'offline' : 'error');
    hideSplash();
  }, []);

  const handleHttpError = useCallback((event: WebViewHttpErrorEvent) => {
    // react-native-webview reports only the main document here, on both
    // platforms (RNCWebViewClient.java checks isForMainFrame, RNCWebViewImpl.m
    // forMainFrame), so a failing API call or tile — the trails endpoint's
    // 503 with no database, which the page handles itself — never covers
    // the map. The origin check keeps an off-site page's failure out too.
    if (!isSiteUrl(event.nativeEvent.url)) return;
    if (event.nativeEvent.statusCode >= 500) setFailure('error');
  }, []);

  const retry = useCallback(() => {
    setFailure(null);
    setIsLoading(true);
    webViewRef.current?.reload();
  }, []);

  // What the Play Store button opens; iOS updates come from Settings.
  const storeComponent =
    staleEngine && staleEngine.component !== 'ios'
      ? staleEngine.component
      : null;

  return (
    <View
      style={[
        styles.container,
        {
          paddingTop: insets.top,
          paddingBottom: insets.bottom,
          paddingLeft: insets.left,
          paddingRight: insets.right,
          backgroundColor: site.themeColor,
        },
      ]}
    >
      <View style={styles.page}>
        <WebView<object>
          key={webViewGeneration}
          ref={webViewRef}
          source={{ uri: startUrl }}
          style={styles.webView}
          injectedJavaScriptObject={INJECTED_OBJECT}
          injectedJavaScriptBeforeContentLoaded={DOCUMENT_START_SCRIPT}
          onMessage={handleMessage}
          onLoadEnd={handleLoadEnd}
          onNavigationStateChange={handleNavigationStateChange}
          onShouldStartLoadWithRequest={handleShouldStartLoad}
          onError={handleError}
          onHttpError={handleHttpError}
          onContentProcessDidTerminate={handleWebProcessGone}
          onRenderProcessGone={handleWebProcessGone}
          // Let every scheme reach onShouldStartLoadWithRequest. With the
          // default list the library decides non-http links itself, behind a
          // `canOpenURL` check that fails for mailto: and tel: unless the app
          // declares them.
          originWhitelist={['*']}
          // The error screen below replaces the platform's own error page.
          renderError={() => <View style={styles.cover} />}
          // Lets the server and the page tell app traffic from browser traffic,
          // and which app version it is talking to.
          applicationNameForUserAgent={`BikemapApp/${appVersion} (${Platform.OS}; ${site.id})`}
          // WKWebView runs the site's offline service worker only in a view
          // limited to the build's WKAppBoundDomains (app.config.ts). Off-site
          // links already leave for the OS above, and script injection is
          // refused only in frames that are not app-bound, so neither the
          // bridge nor link handling changes. Android ignores it.
          limitsNavigationsToAppBoundDomains={site.appBoundDomains.length > 0}
          // Location comes over the bridge, never from the WebView's own
          // prompt (which WKWebView would show again on every launch).
          geolocationEnabled={false}
          // `target=_blank` loads here, where the navigation check above sees
          // it, instead of in a second WebView nobody is showing.
          setSupportMultipleWindows={false}
          // A swipe from the screen edge pans the map; it must not also
          // navigate.
          allowsBackForwardNavigationGestures={false}
          allowsLinkPreview={false}
          // The page is an app screen, not a document: no rubber-banding, no
          // pull to refresh, and no scaling by the system font size (which
          // would reflow the map controls on Android).
          bounces={false}
          overScrollMode="never"
          pullToRefreshEnabled={false}
          textZoom={100}
          setBuiltInZoomControls={false}
          contentInsetAdjustmentBehavior="never"
          automaticallyAdjustContentInsets={false}
          domStorageEnabled
          // Inspectable with chrome://inspect (Android) or Safari (iOS) in
          // every build that is not headed for the stores.
          webviewDebuggingEnabled={appVariant !== 'production'}
        />
        {isLoading && !failure && (
          <View style={styles.cover} pointerEvents="none">
            <ActivityIndicator size="large" color="#1f2937" />
          </View>
        )}
        {staleEngine && !failure && (
          <View style={styles.cover}>
            <Text style={styles.errorTitle}>
              {STALE_ENGINE_TITLES[staleEngine.component]}
            </Text>
            <Text style={styles.errorBody}>
              {staleEngineMessage(staleEngine)}
            </Text>
            {storeComponent && (
              <Pressable
                onPress={() => openPlayStoreListing(storeComponent)}
                style={styles.retryButton}
                accessibilityRole="button"
              >
                <Text style={styles.retryLabel}>Open the Play Store</Text>
              </Pressable>
            )}
            <Pressable
              onPress={() => setStaleEngine(null)}
              style={styles.secondaryButton}
              accessibilityRole="button"
            >
              <Text style={styles.secondaryLabel}>Continue anyway</Text>
            </Pressable>
          </View>
        )}
        {failure && (
          <View style={styles.cover}>
            <Text style={styles.errorTitle}>
              {failure === 'offline'
                ? 'You’re offline'
                : `Can’t reach ${site.name}`}
            </Text>
            <Text style={styles.errorBody}>
              {failure === 'offline'
                ? 'The map needs a connection the first time it opens. After that it opens without one. Check your signal and try again.'
                : 'Something went wrong loading the map. Try again in a moment.'}
            </Text>
            <Pressable
              onPress={retry}
              style={styles.retryButton}
              accessibilityRole="button"
            >
              <Text style={styles.retryLabel}>Try again</Text>
            </Pressable>
          </View>
        )}
      </View>
    </View>
  );
}

type StaleEngine = Extract<EngineCheck, { isSupported: false }>;

const STALE_ENGINE_TITLES: Record<StaleEngine['component'], string> = {
  'android-chrome': 'Update Chrome',
  'android-webview': 'Update Android System WebView',
  ios: 'This map needs a newer iOS',
};

function staleEngineMessage({ component, current, required }: StaleEngine) {
  switch (component) {
    case 'android-chrome':
      return `On this version of Android the map runs on Chrome, which needs to be version ${required} or later; this phone has ${current}. Update Chrome in the Play Store, then reopen ${site.name}. (If Chrome is turned off, update Android System WebView instead.)`;
    case 'android-webview':
      return `The map needs Android System WebView ${required} or later, and this phone has ${current}. Update it in the Play Store, then reopen ${site.name}.`;
    case 'ios':
      return `The map needs iOS ${required} or later, and this device has iOS ${current}. You can update in Settings › General › Software Update.`;
  }
}

/** The Play Store app if it is there, its web page otherwise. */
function openPlayStoreListing(component: AndroidEngineComponent): void {
  const [appUrl, webUrl] = playStoreUrls(component);
  void Linking.openURL(appUrl).catch(() =>
    Linking.openURL(webUrl).catch(() => {}),
  );
}

function hideSplash(): void {
  // Rejects when the splash is already gone, which is the state we want.
  void SplashScreen.hideAsync().catch(() => {});
}

const PAGE_BACKGROUND = '#f3f4f6';

const NO_INSETS = { top: 0, right: 0, bottom: 0, left: 0 };

const styles = StyleSheet.create({
  container: { flex: 1 },
  // Overlays cover the page only, so Android's inset safe areas keep the
  // theme colour.
  page: { flex: 1 },
  webView: { flex: 1, backgroundColor: PAGE_BACKGROUND },
  cover: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 32,
    backgroundColor: PAGE_BACKGROUND,
  },
  errorTitle: { fontSize: 18, fontWeight: '600', color: '#1f2937' },
  errorBody: {
    marginTop: 8,
    textAlign: 'center',
    color: '#4b5563',
    lineHeight: 20,
  },
  retryButton: {
    marginTop: 20,
    paddingHorizontal: 20,
    paddingVertical: 10,
    borderRadius: 9999,
    backgroundColor: '#2563eb',
  },
  retryLabel: { color: '#fff', fontWeight: '600' },
  secondaryButton: {
    marginTop: 12,
    paddingHorizontal: 20,
    paddingVertical: 10,
  },
  secondaryLabel: { color: '#2563eb', fontWeight: '600' },
});
