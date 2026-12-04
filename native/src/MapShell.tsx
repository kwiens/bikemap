import * as Linking from 'expo-linking';
import * as SplashScreen from 'expo-splash-screen';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  BackHandler,
  Keyboard,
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
import { expoHaptics } from './adapters/haptics';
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
import { safeAreaScript } from './bridge/safe-area';
import { isCancelledLoad, isOfflineError } from './network-errors';
import { appVariant, appVersion } from './runtime';
import { launchFileUris, restartUrl } from './links';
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

/** The splash screen is held until the page says its map is drawn
 *  (`page/ready`), but never longer than this: a slow network, or a page
 *  saved offline before it learned to say so, must not look like a frozen
 *  app. */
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
 * The WebView fills the screen on both platforms, as a native map app's map
 * does: the status bar, the notch and the navigation bar or home indicator
 * are drawn over it. The page keeps its controls clear of them with its
 * `--safe-*` insets (bridge/safe-area.ts says where those come from), and a
 * light scrim under the status bar keeps its dark icons legible over any
 * part of the map. Device checks: README "Edge to edge".
 */
export function MapShell() {
  const insets = useSafeAreaInsets();
  const keyboardHeight = useAndroidKeyboardHeight();
  // WKWebView reports env(safe-area-inset-*) itself. Android WebView does
  // only from version 136, so there the app passes what it measured. While
  // the keyboard is up the WebView ends above it, so nothing is under the
  // navigation bar.
  const safeAreaInjection = useMemo(
    () =>
      safeAreaScript(
        Platform.OS === 'android'
          ? { ...insets, bottom: keyboardHeight > 0 ? 0 : insets.bottom }
          : null,
      ),
    [insets, keyboardHeight],
  );
  const safeAreaInjectionRef = useRef(safeAreaInjection);
  const webViewRef = useRef<SiteWebView>(null);
  // Created and disposed by the effect below, so a remount (Fast Refresh,
  // Strict Mode) gets a fresh host instead of a disposed one that would
  // silently ignore every message.
  const hostRef = useRef<BridgeHost | null>(null);
  const canGoBackRef = useRef(false);

  // Read once: a quick action is taken from the module when read. Where a
  // (re)mounted WebView starts comes from it; later links navigate the live
  // page instead of changing this: both platforms ignore a `source` equal to
  // the one they already have, so the same link twice would do nothing. A
  // link that arrives with no live page to navigate becomes the start of the
  // next WebView instead (`openPage` below).
  const [launch] = useState(() => {
    const link = launchLink();
    return { link, startUrl: initialPageUrl(link) };
  });
  const [startUrl, setStartUrl] = useState(launch.startUrl);
  // A file the app was launched with is imported once, however often the
  // effect below runs.
  const isLaunchLinkHandledRef = useRef(false);
  // Whether the current WebView has started a document, and with it acted
  // on any launch action in `startUrl`. A restart then leaves the action
  // out (`restartUrl`).
  const hasStartUrlLoadedRef = useRef(false);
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

  // Rotation, a navigation-bar mode change or a split screen moves the
  // bars; the page hears about it without reloading.
  useEffect(() => {
    safeAreaInjectionRef.current = safeAreaInjection;
    webViewRef.current?.injectJavaScript(safeAreaInjection);
  }, [safeAreaInjection]);

  // Read by the link listener, which subscribes once.
  const canNavigateRef = useRef(false);
  const isWebProcessDeadRef = useRef(false);
  // A link that arrived while the web process was dead: where the restart
  // goes instead of the launch page.
  const pendingLinkRef = useRef<string | null>(null);
  useEffect(() => {
    canNavigateRef.current = !isLoading && !failure && !isWebProcessDead;
    isWebProcessDeadRef.current = isWebProcessDead;
  }, [isLoading, failure, isWebProcessDead]);

  useEffect(() => {
    const host = createBridgeHost({
      location: expoLocation,
      keepAwake: expoKeepAwake,
      heading: expoHeading,
      share: expoShare,
      haptics: expoHaptics,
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
      // Not `onLoadEnd`, which fires over the page's grey "Loading map…"
      // placeholder, before the map has drawn anything.
      onPageReady: hideSplash,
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

  // A failed load never sends `page/ready`, and a page on an engine too old
  // for the site may never get that far: the error or update screen is what
  // the rider needs to see.
  useEffect(() => {
    if (failure || staleEngine) hideSplash();
  }, [failure, staleEngine]);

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
  //
  // Only a page that has loaded can be navigated. A dead web process takes
  // nothing (the restart below starts at the link); a page still loading,
  // or one behind the error screen, is replaced by a WebView that starts
  // there. Injecting into either would drop the link.
  useEffect(() => {
    const openPage = (page: string) => {
      if (isWebProcessDeadRef.current) {
        pendingLinkRef.current = page;
        return;
      }
      if (!canNavigateRef.current) {
        canGoBackRef.current = false;
        hasStartUrlLoadedRef.current = false;
        setFailure(null);
        setIsLoading(true);
        setStartUrl(page);
        setWebViewGeneration((generation) => generation + 1);
        return;
      }
      webViewRef.current?.injectJavaScript(
        `window.location.href = ${JSON.stringify(page)}; true;`,
      );
    };
    const importFile = async (uri: string) => {
      const pending = await readIncomingFile(uri, expoFileSource);
      discardInboxCopy(uri);
      hostRef.current?.fileReceived(pending);
    };
    const handleLink = (link: string) => {
      const incoming = incomingLinkFor(link);
      if (!incoming) return;
      if (incoming.kind === 'file') {
        void importFile(incoming.uri);
      } else if (incoming.kind === 'share') {
        for (const uri of takeSharedFileUris()) void importFile(uri);
      } else {
        openPage(incoming.url);
      }
    };

    // The launch link's page is already where the WebView starts. Its files,
    // and an Android share (which a cold start reports with no link), are
    // imported here.
    if (!isLaunchLinkHandledRef.current) {
      isLaunchLinkHandledRef.current = true;
      const incoming = launch.link ? incomingLinkFor(launch.link) : null;
      for (const uri of launchFileUris(incoming, takeSharedFileUris)) {
        void importFile(uri);
      }
    }

    const linkSubscription = Linking.addEventListener('url', ({ url }) =>
      handleLink(url),
    );
    // An iOS quick action chosen while the app runs.
    const stopShortcuts = onShortcut(() => {
      const shortcut = takeShortcutLink();
      if (shortcut) handleLink(shortcut);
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
      const pendingLink = pendingLinkRef.current;
      pendingLinkRef.current = null;
      // A Record shortcut's start page, opened again, would start a second
      // ride (its first may even be finished).
      const hasStartUrlLoaded = hasStartUrlLoadedRef.current;
      hasStartUrlLoadedRef.current = false;
      setStartUrl((current) =>
        restartUrl(current, { pendingLink, hasStartUrlLoaded }),
      );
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
      hasStartUrlLoadedRef.current = true;
      hostRef.current?.pageReloaded();
      // Android can run the document-start injection after the page's own
      // scripts, and the insets may have changed since it was built.
      webViewRef.current?.injectJavaScript(safeAreaInjectionRef.current);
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

  // The splash stays up past this: see `onPageReady`.
  const handleLoadEnd = useCallback(() => {
    setIsLoading(false);
  }, []);

  const handleError = useCallback((event: WebViewErrorEvent) => {
    const { code, domain } = event.nativeEvent;
    if (isCancelledLoad(Platform.OS, code)) return;
    // Android replaces the page with its error page, which never announces
    // itself; on iOS a failed navigation leaves the previous page running.
    if (Platform.OS === 'android') hostRef.current?.pageReloaded();
    setFailure(isOfflineError(Platform.OS, code, domain) ? 'offline' : 'error');
  }, []);

  const handleHttpError = useCallback((event: WebViewHttpErrorEvent) => {
    // react-native-webview reports only the main document here, on both
    // platforms (RNCWebViewClient.java checks isForMainFrame, RNCWebViewImpl.m
    // forMainFrame), so a failing API call or tile — the trails endpoint's
    // 503 with no database, which the page handles itself — never covers
    // the map. The origin check keeps an off-site page's failure out too.
    //
    // Any error document is shown as it is, so lift the splash for it: a
    // platform page (Vercel's 401 behind deployment protection, a CDN 404)
    // is not our layout and never sends `page/ready`. Our own 404 does, and
    // lifting early for it costs nothing.
    if (event.nativeEvent.statusCode >= 400) hideSplash();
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
    <View style={styles.container}>
      <View
        style={[
          styles.page,
          // The keyboard and the navigation bar under it.
          keyboardHeight > 0 && {
            marginBottom: keyboardHeight + insets.bottom,
          },
        ]}
      >
        <WebView<object>
          key={webViewGeneration}
          ref={webViewRef}
          source={{ uri: startUrl }}
          style={styles.webView}
          injectedJavaScriptObject={INJECTED_OBJECT}
          injectedJavaScriptBeforeContentLoaded={
            DOCUMENT_START_SCRIPT + safeAreaInjection
          }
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
      <View
        pointerEvents="none"
        style={[styles.statusBarScrim, { height: insets.top + SCRIM_FADE }]}
      />
    </View>
  );
}

/**
 * How far the software keyboard reaches above the navigation bar, on
 * Android; 0 while it is hidden, and always 0 on iOS.
 *
 * Android 15 draws every app edge to edge, and then `adjustResize` no longer
 * shrinks the window for the keyboard: the app has to. WebView 139 and later
 * would shrink its own visual viewport where the keyboard overlaps it, but an
 * older WebView does nothing and the keyboard covers the sidebar's search
 * results. So the WebView ends above the keyboard, as it did before
 * edge-to-edge. WKWebView handles the keyboard itself.
 */
function useAndroidKeyboardHeight(): number {
  const [height, setHeight] = useState(0);
  useEffect(() => {
    if (Platform.OS !== 'android') return;
    // React Native reports the keyboard's height above the navigation bar
    // (ReactRootView: ime().bottom - systemBars().bottom), and reports again
    // when it changes height while open.
    const shown = Keyboard.addListener('keyboardDidShow', (event) => {
      setHeight(Math.max(0, event.endCoordinates.height));
    });
    const hidden = Keyboard.addListener('keyboardDidHide', () => setHeight(0));
    return () => {
      shown.remove();
      hidden.remove();
    };
  }, []);
  return height;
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

/** How far below the status bar the scrim fades out, in dp. */
const SCRIM_FADE = 12;

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: PAGE_BACKGROUND },
  page: { flex: 1 },
  // Dark status bar icons (App.tsx) over a light veil: legible over pale
  // streets, dark forest and the sidebar's header alike, while the map still
  // shows through. Android draws its own contrast scrim behind the 3-button
  // navigation bar, and the gesture handle adapts to what is under it.
  statusBarScrim: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    backgroundImage:
      'linear-gradient(to bottom, rgba(255, 255, 255, 0.72) 0%, rgba(255, 255, 255, 0.55) 70%, rgba(255, 255, 255, 0) 100%)',
  },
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
